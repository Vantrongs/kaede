//! Worker tasks carry serialized messages and numeric IDs. The event loop owns
//! the native channels and resolvers, including their Webview drop callbacks.
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, VecDeque},
    future::Future,
    panic::{catch_unwind, AssertUnwindSafe},
    pin::Pin,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    ipc::{Channel, InvokeError, InvokeResponseBody, IpcResponse},
    AppHandle, Emitter, Manager,
};
use tokio::sync::Semaphore;

type Task = Box<dyn FnOnce() + Send>;
type Post = Arc<dyn Fn(Task) -> tauri::Result<()> + Send + Sync>;
type Reply = Result<InvokeResponseBody, InvokeError>;
type Responder = Box<dyn FnOnce(Reply)>;

thread_local! {
    static NEXT: Cell<u64> = const { Cell::new(0) };
    static REPLIES: RefCell<HashMap<u64, Responder>> = RefCell::default();
    static CHANNELS: RefCell<HashMap<u64, Channel>> = RefCell::default();
}

fn next_id() -> u64 {
    NEXT.with(|next| {
        let id = next.get().checked_add(1).expect("IPC IDs exhausted");
        next.set(id);
        id
    })
}

const MAX_DRAIN_BATCH: usize = 64;
pub(super) const MAX_OUTPUT_BATCHES: usize = 8;
const MAX_OUTPUT_PER_TURN: usize = MAX_OUTPUT_BATCHES;
const DRAIN_PAUSE: Duration = Duration::from_millis(8);
const WAKE_RETRY_DELAY: Duration = Duration::from_millis(16);

type Work = Pin<Box<dyn Future<Output = ()> + Send>>;

enum Lane {
    Control,
    Process,
}

#[derive(Default)]
struct Pending {
    actions: VecDeque<Task>,
    output: VecDeque<Task>,
    scheduled: bool,
    draining: bool,
    closed: bool,
}

impl Pending {
    fn has_work(&self) -> bool {
        !self.actions.is_empty() || (!self.closed && !self.output.is_empty())
    }
}

pub(super) struct Queue {
    wake: Post,
    pending: Mutex<Pending>,
    output_slots: Semaphore,
}

struct Drain<'a>(&'a Arc<Queue>);

impl Drop for Drain<'_> {
    fn drop(&mut self) {
        let mut pending = self.0.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.draining = false;
        if pending.has_work() && !pending.scheduled {
            pending.scheduled = true;
            drop(pending);
            // Wry executes main-thread posts inline. Post the next turn from a worker.
            let queue = self.0.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(DRAIN_PAUSE).await;
                queue.schedule();
            });
        }
    }
}

fn run_callback(context: &str, action: impl FnOnce()) {
    if let Err(panic) = catch_unwind(AssertUnwindSafe(action)) {
        let message = panic
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| panic.downcast_ref::<String>().map(String::as_str))
            .unwrap_or("non-string panic");
        log::error!("{context} panicked: {message}");
        if let Err(secondary) = catch_unwind(AssertUnwindSafe(move || drop(panic))) {
            // The destructor's own panic payload could have the same destructor.
            std::mem::forget(secondary);
        }
    }
}

impl Queue {
    fn new(wake: Post) -> Arc<Self> {
        Arc::new(Self {
            wake,
            pending: Mutex::default(),
            output_slots: Semaphore::new(MAX_OUTPUT_BATCHES),
        })
    }

    fn push(
        self: &Arc<Self>,
        lane: Lane,
        task: impl FnOnce() + Send + 'static,
    ) -> tauri::Result<()> {
        if self.enqueue(lane, task)? {
            self.schedule();
        }
        Ok(())
    }

    fn enqueue(&self, lane: Lane, task: impl FnOnce() + Send + 'static) -> tauri::Result<bool> {
        let task: Task = Box::new(task);
        let mut pending = self.pending.lock().unwrap();
        if pending.closed {
            return Err(tauri::Error::FailedToReceiveMessage);
        }
        match lane {
            Lane::Control => pending.actions.push_back(task),
            Lane::Process => pending.output.push_back(task),
        }
        let wake = !pending.scheduled && !pending.draining;
        if wake {
            pending.scheduled = true;
        }
        Ok(wake)
    }

    fn schedule(self: &Arc<Self>) {
        let queue = self.clone();
        if (self.wake)(Box::new(move || queue.drain(true))).is_err() {
            let queue = self.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(WAKE_RETRY_DELAY).await;
                {
                    let mut pending = queue.pending.lock().unwrap();
                    if !pending.has_work() {
                        pending.scheduled = false;
                        return;
                    }
                }
                queue.schedule();
            });
        }
    }

    fn drain(self: &Arc<Self>, from_wakeup: bool) {
        // Declare the guard before the queue lock: flushing can re-enter dispatch.
        #[cfg(any(windows, target_os = "linux"))]
        let mut batch = None;
        let _drain;
        let mut pending = self.pending.lock().unwrap();
        if from_wakeup {
            pending.scheduled = false;
        }
        if pending.draining {
            return;
        }
        pending.draining = true;
        _drain = Drain(self);
        let mut delivered = 0;
        let mut output_delivered = 0;
        while pending.closed || delivered < MAX_DRAIN_BATCH {
            let action = if let Some(action) = pending.actions.pop_front() {
                drop(pending);
                #[cfg(any(windows, target_os = "linux"))]
                batch.get_or_insert_with(crate::ipc_batch::Dispatching::start);
                action
            } else if !pending.closed && output_delivered < MAX_OUTPUT_PER_TURN {
                let Some(output) = pending.output.pop_front() else {
                    break;
                };
                output_delivered += 1;
                drop(pending);
                #[cfg(any(windows, target_os = "linux"))]
                drop(batch.take());
                output
            } else {
                break;
            };
            delivered += 1;
            run_callback("IPC action", action);
            pending = self.pending.lock().unwrap();
        }
    }
}

#[derive(Clone)]
pub(super) struct Dispatcher {
    queue: Arc<Queue>,
    spawn: Arc<dyn Fn(Work) + Send + Sync>,
}

impl Dispatcher {
    fn new(wake: Post, spawn: impl Fn(Work) + Send + Sync + 'static) -> Self {
        Self {
            queue: Queue::new(wake),
            spawn: Arc::new(spawn),
        }
    }

    pub(super) fn for_app(app: &'static AppHandle) -> Self {
        Self::new(Arc::new(move |task| app.run_on_main_thread(task)), |work| {
            tauri::async_runtime::spawn(work);
        })
    }

    pub(super) fn shutdown(&self) {
        {
            let mut pending = self.queue.pending.lock().unwrap();
            pending.closed = true;
            pending.output.clear();
        }
        self.queue.output_slots.close();
        self.queue.drain(false);
        let pending = REPLIES.take();
        for respond in pending.into_values() {
            run_callback("IPC shutdown responder", || {
                respond(Err("Application exiting".into()))
            });
        }
        for channel in CHANNELS.take().into_values() {
            run_callback("IPC shutdown channel cleanup", || drop(channel));
        }
    }

    pub(super) fn dispatch<R, T, F>(
        &self,
        incoming: tauri::ipc::Invoke<R>,
        bind: impl FnOnce(&crate::Invoke<R>) -> Result<F, InvokeError>,
    ) -> bool
    where
        R: tauri::Runtime,
        T: IpcResponse,
        F: Future<Output = Result<T, String>> + Send + 'static,
    {
        if self.queue.pending.lock().unwrap().closed {
            incoming.resolver.reject("Application exiting");
            return true;
        }
        (self.spawn)(Box::pin(prepare(incoming, self.queue.clone(), bind)));
        true
    }
}

pub(super) enum ProcessEvent {
    Output,
    Error,
    Exited,
}

pub(super) async fn emit<R: tauri::Runtime>(
    app: &'static AppHandle<R>,
    event: ProcessEvent,
    payload: impl serde::Serialize,
) -> tauri::Result<()> {
    let dispatcher = app.state::<Dispatcher>().inner();
    let (name, permit) = match event {
        ProcessEvent::Output => (
            "process-output",
            Some(
                dispatcher
                    .queue
                    .output_slots
                    .acquire()
                    .await
                    .map_err(|_| tauri::Error::FailedToReceiveMessage)?,
            ),
        ),
        ProcessEvent::Error => ("process-error", None),
        ProcessEvent::Exited => ("process-exited", None),
    };
    let json = serde_json::to_string(&payload)?;
    dispatcher.queue.push(Lane::Process, move || {
        let _permit = permit;
        if let Err(error) = app.emit_str(name, json) {
            log::warn!("Failed to emit {name}: {error}");
        }
    })
}

struct Completion {
    queue: Arc<Queue>,
    id: Option<u64>,
}

impl Completion {
    fn finish(&mut self, reply: Reply) {
        if let Some(id) = self.id.take() {
            if let Err(error) = self.queue.push(Lane::Control, move || {
                let respond = REPLIES.with_borrow_mut(|pending| pending.remove(&id));
                if let Some(respond) = respond {
                    respond(reply);
                }
            }) {
                log::debug!("IPC response could not reach the event loop: {error}");
            }
        }
    }
}

impl Drop for Completion {
    fn drop(&mut self) {
        if self.id.is_some() {
            self.finish(Err("IPC command interrupted".into()));
        }
    }
}

fn prepare<R, T, F>(
    incoming: tauri::ipc::Invoke<R>,
    queue: Arc<Queue>,
    bind: impl FnOnce(&crate::Invoke<R>) -> Result<F, InvokeError>,
) -> impl Future<Output = ()> + Send + 'static
where
    R: tauri::Runtime,
    T: IpcResponse,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    let tauri::ipc::Invoke {
        message,
        acl,
        resolver,
        ..
    } = incoming;
    let bound = bind(&crate::Invoke {
        message,
        acl,
        queue: queue.clone(),
    });
    let pending = match bound {
        Ok(work) => {
            let id = next_id();
            REPLIES.with_borrow_mut(|pending| {
                pending.insert(id, Box::new(move |reply| resolver.respond(reply)))
            });
            Some((
                Completion {
                    queue,
                    id: Some(id),
                },
                work,
            ))
        }
        Err(error) => {
            resolver.invoke_error(error);
            None
        }
    };
    async move {
        if let Some((mut completion, work)) = pending {
            let reply = work
                .await
                .map_err(InvokeError::from)
                .and_then(|value| value.body().map_err(Into::into));
            completion.finish(reply);
        }
    }
}

struct ChannelHandle {
    id: u64,
    queue: Arc<Queue>,
}

impl Drop for ChannelHandle {
    fn drop(&mut self) {
        let id = self.id;
        let _ = self.queue.push(Lane::Control, move || {
            drop(CHANNELS.with_borrow_mut(|channels| channels.remove(&id)));
        });
    }
}

#[derive(Clone, Copy)]
pub(super) enum Delivery {
    Latest,
    Wait,
}

pub(super) fn channel<T, R: tauri::Runtime>(
    invoke: &crate::Invoke<R>,
    name: &'static str,
    key: &'static str,
    delivery: Delivery,
) -> Result<Channel<T>, InvokeError> {
    let native = crate::argument(invoke, name, key)?;
    Ok(worker_channel(native, invoke.queue.clone(), delivery))
}

fn worker_channel<T>(native: Channel, queue: Arc<Queue>, delivery: Delivery) -> Channel<T> {
    let id = next_id();
    CHANNELS.with_borrow_mut(|channels| channels.insert(id, native));
    let handle = ChannelHandle { id, queue };
    match delivery {
        Delivery::Wait => Channel::new(move |body| {
            let (tx, rx) = std::sync::mpsc::channel();
            let id = handle.id;
            handle.queue.push(Lane::Control, move || {
                let _ = tx.send(deliver(id, body));
            })?;
            rx.recv()
                .map_err(|_| tauri::Error::FailedToReceiveMessage)?
        }),
        Delivery::Latest => {
            let slot = Arc::new(Mutex::new(None));
            Channel::new(move |body| {
                let mut pending = slot.lock().unwrap();
                if pending.is_some() {
                    *pending = Some(body);
                    return Ok(());
                }
                let latest = slot.clone();
                let id = handle.id;
                let wake = handle.queue.enqueue(Lane::Control, move || {
                    let body = latest.lock().unwrap().take().expect("queued snapshot");
                    let _ = deliver(id, body);
                })?;
                *pending = Some(body);
                drop(pending);
                // On the event thread a wakeup can deliver inline.
                if wake {
                    handle.queue.schedule();
                }
                Ok(())
            })
        }
    }
}

fn deliver(id: u64, body: InvokeResponseBody) -> tauri::Result<()> {
    let native = CHANNELS.with_borrow(|channels| channels.get(&id).cloned());
    native
        .ok_or(tauri::Error::FailedToReceiveMessage)?
        .send(body)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::{
        sync::{mpsc, Barrier},
        thread,
    };
    use tauri::{
        ipc::{CallbackFn, InvokeResponse},
        test::{mock_builder, mock_context, noop_assets, INVOKE_KEY},
        webview::InvokeRequest,
        Listener,
    };

    fn event_queue() -> (Post, mpsc::Receiver<Task>) {
        let (schedule, tasks) = mpsc::channel::<Task>();
        let post: Post = Arc::new(move |task| {
            schedule
                .send(task)
                .map_err(|_| tauri::Error::FailedToReceiveMessage)
        });
        (post, tasks)
    }

    pub(crate) fn queued_dispatcher() -> (Dispatcher, mpsc::Receiver<Task>, mpsc::Receiver<Work>) {
        let (wake, tasks) = event_queue();
        let (submit, workers) = mpsc::channel();
        (
            Dispatcher::new(wake, move |work| submit.send(work).unwrap()),
            tasks,
            workers,
        )
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub(crate) fn run_turn(
        actions: impl IntoIterator<Item = impl FnOnce() + Send + 'static>,
        process: impl FnOnce() + Send + 'static,
    ) {
        let (wake, tasks) = event_queue();
        let queue = Queue::new(wake);
        queue.push(Lane::Process, process).unwrap();
        for action in actions {
            queue.push(Lane::Control, action).unwrap();
        }
        tasks.try_recv().unwrap()();
        assert!(tasks.try_recv().is_err());
    }

    #[test]
    fn log_delivery_is_acknowledged_and_the_channel_drops_on_the_event_thread() {
        struct OnDrop(mpsc::Sender<thread::ThreadId>);
        impl Drop for OnDrop {
            fn drop(&mut self) {
                self.0.send(thread::current().id()).unwrap();
            }
        }
        let owner = thread::current().id();
        let (released, dropped) = mpsc::channel();
        let release = OnDrop(released);
        let barrier = Arc::new(Barrier::new(2));
        let entered = barrier.clone();
        let native = Channel::new(move |body| {
            let _keep_alive = &release;
            assert_eq!(thread::current().id(), owner);
            assert_eq!(body.deserialize::<u32>().unwrap(), 17);
            Err(tauri::Error::AssetNotFound("delivery".into()))
        });
        let (post, tasks) = event_queue();
        let queue = Queue::new(post);
        let proxy = worker_channel(native, queue, Delivery::Wait);
        let worker = thread::spawn(move || {
            entered.wait();
            assert!(matches!(
                proxy.send(17_u32),
                Err(tauri::Error::AssetNotFound(_))
            ));
        });
        barrier.wait();
        let deliver = tasks.recv_timeout(Duration::from_secs(5)).unwrap();
        deliver();
        worker.join().unwrap();
        for wake in tasks.try_iter() {
            wake();
        }
        assert_eq!(dropped.try_recv().unwrap(), owner);
    }

    #[test]
    fn latest_update_during_delivery_precedes_reply() {
        let (wake, tasks) = event_queue();
        let queue = Queue::new(wake);
        let rendezvous = Arc::new(Barrier::new(2));
        let sending = rendezvous.clone();
        let (sent, events) = mpsc::channel();
        let report = sent.clone();
        let channel = worker_channel(
            Channel::new(move |body| {
                let event = body.deserialize::<String>()?;
                if event == "first" {
                    sending.wait();
                    sending.wait();
                }
                sent.send(event).unwrap();
                Ok(())
            }),
            queue.clone(),
            Delivery::Latest,
        );
        channel.send("first").unwrap();
        let worker = thread::spawn(move || {
            rendezvous.wait();
            channel.send("final").unwrap();
            drop(channel);
            queue
                .push(Lane::Control, move || report.send("reply".into()).unwrap())
                .unwrap();
            rendezvous.wait();
        });
        tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
        worker.join().unwrap();
        assert_eq!(
            events.try_iter().collect::<Vec<_>>(),
            ["first", "final", "reply"]
        );
    }

    #[test]
    fn panicking_action_does_not_escape_the_drain() {
        struct PanicOnDrop;
        impl Drop for PanicOnDrop {
            fn drop(&mut self) {
                std::panic::panic_any(PanicOnDrop);
            }
        }

        let (wake, tasks) = event_queue();
        let queue = Queue::new(wake);
        let (sent, received) = mpsc::channel();
        queue
            .push(Lane::Control, || panic!("action failed"))
            .unwrap();
        queue
            .push(Lane::Control, || std::panic::panic_any(PanicOnDrop))
            .unwrap();
        queue
            .push(Lane::Control, move || sent.send(()).unwrap())
            .unwrap();

        tasks.try_recv().unwrap()();
        received.try_recv().unwrap();
    }

    #[test]
    fn shutdown_continues_after_responder_and_channel_panics() {
        struct PanicOnDrop(mpsc::Sender<()>);
        impl Drop for PanicOnDrop {
            fn drop(&mut self) {
                self.0.send(()).unwrap();
                panic!("channel cleanup failed");
            }
        }

        let (wake, _tasks) = event_queue();
        let dispatcher = Dispatcher::new(wake, |_| unreachable!());
        let (replies, received) = mpsc::channel();
        let (drops, dropped) = mpsc::channel();
        for id in 0..2 {
            let replies = replies.clone();
            REPLIES.with_borrow_mut(|pending| {
                pending.insert(
                    id,
                    Box::new(move |reply| {
                        replies.send(reply.unwrap_err().0).unwrap();
                        panic!("responder failed");
                    }),
                )
            });
            let guard = PanicOnDrop(drops.clone());
            CHANNELS.with_borrow_mut(|channels| {
                channels.insert(
                    id,
                    Channel::new(move |_| {
                        let _keep_alive = &guard;
                        Ok(())
                    }),
                )
            });
        }

        dispatcher.shutdown();
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            ["Application exiting"; 2]
        );
        assert_eq!(dropped.try_iter().count(), 2);
        assert!(REPLIES.with_borrow(HashMap::is_empty));
        assert!(CHANNELS.with_borrow(HashMap::is_empty));
    }

    #[tokio::test]
    async fn shutdown_releases_backpressured_output() {
        static APP: std::sync::OnceLock<AppHandle<tauri::test::MockRuntime>> =
            std::sync::OnceLock::new();
        let (dispatcher, _tasks, _workers) = queued_dispatcher();
        let app = mock_builder()
            .manage(dispatcher.clone())
            .build(mock_context(noop_assets()))
            .unwrap();
        let handle = APP.get_or_init(|| app.handle().clone());
        let (sent, events) = mpsc::channel();
        for name in ["process-output", "process-error", "process-exited"] {
            let sent = sent.clone();
            app.listen(name, move |_| sent.send(name).unwrap());
        }
        dispatcher
            .queue
            .push(Lane::Control, move || sent.send("reply").unwrap())
            .unwrap();
        for i in 0..MAX_OUTPUT_BATCHES {
            emit(handle, ProcessEvent::Output, i).await.unwrap();
        }
        for event in [ProcessEvent::Error, ProcessEvent::Exited] {
            assert!(matches!(
                futures_util::poll!(std::pin::pin!(emit(handle, event, 7))),
                std::task::Poll::Ready(Ok(()))
            ));
        }
        let mut blocked = std::pin::pin!(emit(handle, ProcessEvent::Output, MAX_OUTPUT_BATCHES));
        assert!(futures_util::poll!(&mut blocked).is_pending());
        dispatcher.shutdown();
        assert_eq!(events.try_iter().collect::<Vec<_>>(), ["reply"]);
        assert!(matches!(
            blocked.await,
            Err(tauri::Error::FailedToReceiveMessage)
        ));
        assert_eq!(
            dispatcher.queue.output_slots.available_permits(),
            MAX_OUTPUT_BATCHES
        );
    }

    #[tokio::test]
    async fn refilling_output_yields_to_an_invoke_reply_and_the_next_turn() {
        static APP: std::sync::OnceLock<AppHandle<tauri::test::MockRuntime>> =
            std::sync::OnceLock::new();
        let (dispatcher, tasks, workers) = queued_dispatcher();
        let app = mock_builder()
            .manage(dispatcher)
            .invoke_handler(crate::bind_at_dispatch(&APP, |_| false))
            .build(mock_context(noop_assets()))
            .unwrap();
        let handle = APP.get_or_init(|| app.handle().clone());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let (sent, received) = mpsc::channel();
        let (refilled, refill) = mpsc::channel();
        let output = sent.clone();
        app.listen("process-output", move |event| {
            let index: usize = serde_json::from_str(event.payload()).unwrap();
            output.send(Some(index)).unwrap();
            if index == 1 {
                // The first callback released a permit. Resume once its replacement and reply are queued.
                refill.recv_timeout(Duration::from_secs(5)).unwrap();
            }
        });
        for i in 0..MAX_OUTPUT_BATCHES {
            emit(handle, ProcessEvent::Output, i).await.unwrap();
        }
        invoke(
            window.as_ref(),
            "hash_request_md5",
            b"abc".to_vec().into(),
            move |reply| {
                assert!(matches!(reply, InvokeResponse::Ok(_)));
                sent.send(None).unwrap();
            },
        );
        let hash = workers.try_recv().unwrap();
        let count = MAX_OUTPUT_BATCHES + MAX_OUTPUT_PER_TURN;
        let producer = thread::spawn(move || {
            tauri::async_runtime::block_on(async {
                emit(handle, ProcessEvent::Output, MAX_OUTPUT_BATCHES)
                    .await
                    .unwrap();
                hash.await;
                refilled.send(()).unwrap();
                for i in MAX_OUTPUT_BATCHES + 1..count {
                    emit(handle, ProcessEvent::Output, i).await.unwrap();
                }
            });
        });

        tasks.try_recv().unwrap()();
        let mut first_turn = received.try_iter();
        assert_eq!(first_turn.next(), Some(Some(0)));
        assert_eq!(first_turn.next(), Some(Some(1)));
        assert_eq!(first_turn.next(), Some(None));
        assert!(first_turn.eq((2..MAX_OUTPUT_PER_TURN).map(Some)));
        producer.join().unwrap();
        tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
        assert!(received
            .try_iter()
            .eq((MAX_OUTPUT_PER_TURN..count).map(Some)));
    }

    #[tokio::test]
    async fn reliable_actions_remain_ordered_across_drain_turns() {
        let (wake, tasks) = event_queue();
        let queue = Queue::new(wake);
        let (sent, received) = mpsc::channel();
        let count = MAX_DRAIN_BATCH * 2 + 1;
        for index in 0..count {
            let sent = sent.clone();
            queue
                .push(Lane::Control, move || sent.send(index).unwrap())
                .unwrap();
        }
        for start in (0..count).step_by(MAX_DRAIN_BATCH) {
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            assert_eq!(
                received.try_iter().collect::<Vec<_>>(),
                (start..(start + MAX_DRAIN_BATCH).min(count)).collect::<Vec<_>>()
            );
        }
    }

    pub(crate) fn invoke(
        view: &tauri::Webview<tauri::test::MockRuntime>,
        cmd: &str,
        body: tauri::ipc::InvokeBody,
        respond: impl FnOnce(InvokeResponse) + Send + Sync + 'static,
    ) {
        let owner = thread::current().id();
        view.clone().on_message(
            InvokeRequest {
                cmd: cmd.into(),
                body,
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
            Box::new(move |_, _, response, _, _| {
                assert_eq!(thread::current().id(), owner);
                respond(response);
            }),
        );
    }

    #[test]
    fn application_commands_reply_and_emit_process_events_on_the_event_thread() {
        static APP: std::sync::OnceLock<AppHandle<tauri::test::MockRuntime>> =
            std::sync::OnceLock::new();
        let (wake, tasks) = event_queue();
        let dispatcher = Dispatcher::new(wake, |work| {
            tauri::async_runtime::spawn(work);
        });
        let app = mock_builder()
            .plugin(tauri_plugin_shellx::init(true))
            .manage(crate::processes::ProcessRegistry::default())
            .manage(dispatcher)
            .invoke_handler(crate::bind_at_dispatch(&APP, |_| false))
            .build(mock_context(noop_assets()))
            .unwrap();
        APP.set(app.handle().clone()).unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let dispatch = |cmd, body| {
            let (tx, rx) = mpsc::channel();
            invoke(window.as_ref(), cmd, body, move |reply| {
                tx.send(reply).unwrap()
            });
            loop {
                match rx.try_recv() {
                    Ok(InvokeResponse::Ok(body)) => return body,
                    Ok(InvokeResponse::Err(error)) => panic!("{cmd}: {error:?}"),
                    Err(mpsc::TryRecvError::Disconnected) => panic!("missing reply for {cmd}"),
                    Err(mpsc::TryRecvError::Empty) => {
                        tasks.recv_timeout(Duration::from_secs(5)).unwrap()()
                    }
                }
            }
        };
        let body = dispatch("hash_request_md5", b"abc".to_vec().into());
        assert_eq!(
            body.deserialize::<String>().unwrap(),
            "900150983cd24fb0d6963f7d28e17f72"
        );
        // Run this test executable with no matching tests for a portable child with known output.
        let spec = serde_json::json!({"spec": {
            "program": {"type": "path", "value": std::env::current_exe().unwrap()},
            "args": ["--exact", "nonexistent-test"], "token": "child", "kind": "test"
        }});
        let body = dispatch("run_process", spec.clone().into());
        let collected: serde_json::Value = body.deserialize().unwrap();
        assert_eq!(collected["code"], 0);
        assert!(collected["stdout"]
            .as_str()
            .unwrap()
            .contains("running 0 tests"));

        let owner = thread::current().id();
        let (send, events) = mpsc::channel();
        for name in ["process-output", "process-exited"] {
            let send = send.clone();
            app.listen(name, move |event| {
                assert_eq!(thread::current().id(), owner);
                send.send((
                    name,
                    serde_json::from_str::<serde_json::Value>(event.payload()).unwrap(),
                ))
                .unwrap();
            });
        }
        let spawned = dispatch("spawn_process", spec.into());
        let mut lines = Vec::new();
        loop {
            let Ok((name, event)) = events.try_recv() else {
                tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
                continue;
            };
            assert_eq!(event["token"], "child");
            if name == "process-exited" {
                assert_eq!(event["code"], 0);
                break;
            }
            lines.extend_from_slice(event["lines"].as_array().unwrap());
        }
        assert!(lines.iter().any(|line| line == "running 0 tests"));
        assert_eq!(
            spawned.deserialize::<serde_json::Value>().unwrap()["token"],
            "child"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn dispatch_binds_in_order_and_replies_and_releases_channels_on_event_thread() {
        let (post, tasks) = event_queue();
        let reject_first = std::sync::atomic::AtomicBool::new(true);
        let (submit, workers) = mpsc::channel::<Work>();
        let dispatcher = Dispatcher::new(
            Arc::new(move |task| {
                if reject_first.swap(false, std::sync::atomic::Ordering::Relaxed) {
                    Err(tauri::Error::FailedToReceiveMessage)
                } else {
                    post(task)
                }
            }),
            move |work| submit.send(work).unwrap(),
        );
        let owner = thread::current().id();
        let quiet_file = tempfile::NamedTempFile::new().unwrap();
        let (events, progress) = mpsc::channel();
        let order = Arc::new(Mutex::new(Vec::new()));
        let send_order = order.clone();
        static APP: std::sync::OnceLock<AppHandle<tauri::test::MockRuntime>> =
            std::sync::OnceLock::new();
        let files = tempfile::tempdir().unwrap();
        let transport = crate::http::Transport::new().unwrap();
        let app = mock_builder()
            .channel_interceptor(move |_, callback, _, body| {
                assert_eq!(thread::current().id(), owner);
                if callback.0 == 1 {
                    send_order.lock().unwrap().push("progress");
                }
                events
                    .send((
                        callback.0,
                        body.clone().deserialize::<serde_json::Value>().unwrap(),
                    ))
                    .unwrap();
                true
            })
            .manage(Arc::new(crate::logging::LogTail::new(
                quiet_file.path().into(),
            )))
            .manage(crate::mod_store::ModStore::new(
                files.path(),
                transport.clone(),
            ))
            .manage(transport)
            .manage(crate::downloads::CancelFlags::default())
            .manage(dispatcher.clone())
            .invoke_handler(crate::bind_at_dispatch(&APP, |_| false))
            .build(mock_context(noop_assets()))
            .unwrap();
        APP.set(app.handle().clone()).unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let dispatch_to = |view: &tauri::Webview<tauri::test::MockRuntime>,
                           cmd: &str,
                           body: tauri::ipc::InvokeBody| {
            let (tx, rx) = mpsc::channel();
            let order = order.clone();
            let batch = cmd == "concurrently_download";
            invoke(view, cmd, body, move |response| {
                if batch {
                    order.lock().unwrap().push("report");
                }
                tx.send(response).unwrap();
            });
            (workers.recv_timeout(Duration::from_secs(5)).unwrap(), rx)
        };
        let dispatch =
            |cmd: &str, body: serde_json::Value| dispatch_to(window.as_ref(), cmd, body.into());
        let server = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        server.set_nonblocking(true).unwrap();
        let url = format!("http://{}/asset", server.local_addr().unwrap());
        let path = files.path().join("asset");
        let batch = || {
            dispatch(
                "concurrently_download",
                serde_json::json!({
                    "cancelId":"id","entries":[{"url":url,"path":path}],"label":"batch",
                    "concurrency":1,"debug":false,"onProgress":"__CHANNEL__:1"
                }),
            )
        };
        let (start, report) = batch();
        let (record, received) = mpsc::channel();
        let backlog = 8192;
        let queued = worker_channel(
            Channel::new(move |body| {
                assert_eq!(thread::current().id(), owner);
                record.send(body.deserialize::<usize>()?).unwrap();
                Ok(())
            }),
            dispatcher.queue.clone(),
            Delivery::Latest,
        );
        for index in 0..backlog {
            queued.send(index).unwrap();
        }
        assert_eq!(dispatcher.queue.pending.lock().unwrap().actions.len(), 1);
        drop(queued);
        let (cancel, cancelled) =
            dispatch("cancel_downloads", serde_json::json!({"cancelId":"id"}));
        assert!(received.try_recv().is_err());
        tokio::spawn(tokio::time::timeout(Duration::from_secs(5), start))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            server.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        assert!(!path.exists());
        tokio::spawn(cancel).await.unwrap();
        tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
        assert_eq!(received.try_iter().collect::<Vec<_>>(), [backlog - 1]);
        assert_eq!(*order.lock().unwrap(), ["progress", "report"]);
        assert_eq!(
            progress.try_iter().last().unwrap(),
            (
                1,
                serde_json::json!({"current":{}, "success":0, "failed":0})
            )
        );
        let InvokeResponse::Ok(value) = cancelled.try_recv().unwrap() else {
            panic!("cancel failed")
        };
        assert!(value.deserialize::<bool>().unwrap());
        let InvokeResponse::Ok(value) = report.try_recv().unwrap() else {
            panic!("batch failed")
        };
        let report = value.deserialize::<serde_json::Value>().unwrap();
        assert_eq!(report["cancelled"], true);
        assert_eq!(report["failed"], 0);
        for (command, args, expected) in [
            (
                "fetch_http_document",
                serde_json::json!({"request":{
                "url":url, "method":"GET", "headers":[], "followRedirects":true
            }, "cancelId":"id"}),
                "Request cancelled",
            ),
            (
                "download_mrpack",
                serde_json::json!({"file":{
                "url":url, "size":1, "hashes":{"sha512":"a".repeat(128), "sha1":"a".repeat(40)}
            }, "cancelId":"id"}),
                "Installation cancelled",
            ),
        ] {
            let (work, reply) = dispatch(command, args);
            let cancel = || dispatch("cancel_downloads", serde_json::json!({"cancelId":"id"}));
            let (notify, response) = cancel();
            tokio::spawn(notify).await.unwrap();
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            let InvokeResponse::Ok(value) = response.try_recv().unwrap() else {
                panic!("cancel failed")
            };
            assert!(value.deserialize::<bool>().unwrap());
            tokio::time::timeout(Duration::from_secs(5), work)
                .await
                .unwrap();
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            let InvokeResponse::Err(error) = reply.try_recv().unwrap() else {
                panic!("{command} succeeded")
            };
            assert_eq!(error.0, expected);
            let (again, response) = cancel();
            again.await;
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            let InvokeResponse::Ok(value) = response.try_recv().unwrap() else {
                panic!("cancel failed")
            };
            assert!(!value.deserialize::<bool>().unwrap());
            assert_eq!(
                server.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
        for abort in [true, false] {
            let (work, reply) = batch();
            assert_eq!(CHANNELS.with_borrow(HashMap::len), 1);
            if abort {
                thread::spawn(move || drop(work)).join().unwrap();
            } else {
                let panic = tokio::spawn(async move {
                    let mut work = work;
                    assert!(futures_util::poll!(&mut work).is_pending());
                    panic!("worker interrupted");
                })
                .await
                .unwrap_err()
                .into_panic();
                assert_eq!(panic.downcast_ref::<&str>(), Some(&"worker interrupted"));
            }
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            let InvokeResponse::Err(error) = reply.try_recv().unwrap() else {
                panic!("interrupted command succeeded")
            };
            assert_eq!(error.0, "IPC command interrupted");
            assert!(matches!(
                reply.try_recv(),
                Err(mpsc::TryRecvError::Disconnected)
            ));
            while !CHANNELS.with_borrow(HashMap::is_empty) {
                tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            }
        }
        let view: &tauri::Webview<_> = window.as_ref();
        let baseline = view.resources_table().names().count();
        let documents = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        for (index, code) in [304, 204, 404, 302, 503]
            .into_iter()
            .cycle()
            .take(15)
            .enumerate()
        {
            let binary = code == 503;
            let envelope = serde_json::json!({"request": {
                "url": format!("http://{}/", documents.local_addr().unwrap()),
                "method": if binary {"POST"} else {"GET"}, "headers":[], "followRedirects":false
            }});
            let payload = if binary {
                let mut bytes = serde_json::to_vec(&envelope).unwrap();
                bytes.extend_from_slice(b"\n\x00\xff");
                if index % 2 == 0 {
                    tauri::ipc::InvokeBody::Json(serde_json::json!(bytes))
                } else {
                    tauri::ipc::InvokeBody::Raw(bytes)
                }
            } else {
                envelope.into()
            };
            let (work, reply) = dispatch_to(view, "fetch_http_document", payload);
            let (worker, ()) = tokio::time::timeout(Duration::from_secs(5),async {
                tokio::join!(tokio::spawn(work), async {
                    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
                    use crate::downloads::mock_http::respond;
                    let (socket, _) = documents.accept().await.unwrap();
                    let mut reader = BufReader::new(socket);
                    let mut headers = Vec::new();
                    while !headers.ends_with(b"\r\n\r\n") {
                        assert_ne!(reader.read_until(b'\n', &mut headers).await.unwrap(), 0);
                    }
                    if binary {
                        let mut bytes = [0;2];
                        reader.read_exact(&mut bytes).await.unwrap();
                        assert_eq!(bytes,[0,255]);
                    }
                    respond(reader.into_inner(),format!("HTTP/1.1 {code} test\r\nLocation: /outside\r\nContent-Length: 0\r\n\r\n").as_bytes()).await;
                })
            }).await.unwrap();
            worker.unwrap();
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
            assert!(matches!(
                reply.try_recv(),
                Ok(InvokeResponse::Ok(InvokeResponseBody::Raw(_)))
            ));
            assert_eq!(view.resources_table().names().count(), baseline);
        }
        let quiet = tauri::WebviewWindowBuilder::new(&app, "quiet", Default::default())
            .build()
            .unwrap();
        let view: &tauri::Webview<_> = quiet.as_ref();
        let parent = view.window();
        use tauri::Manager;
        crate::logging::page_changed(&mut parent.resources_table(), false);
        let (work, reply) = dispatch_to(
            view,
            "stream_logs",
            serde_json::json!({"onEvent":"__CHANNEL__:2"}).into(),
        );
        let stream = tokio::spawn(work);
        tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
        assert_eq!(
            progress.try_recv().unwrap(),
            (2, serde_json::json!({"type":"snapshot", "data":[]}))
        );
        view.close().unwrap();
        assert!(parent.webviews().is_empty());
        tokio::time::timeout(Duration::from_secs(5), stream)
            .await
            .unwrap()
            .unwrap();
        while !REPLIES.with_borrow(HashMap::is_empty) || !CHANNELS.with_borrow(HashMap::is_empty) {
            tasks.recv_timeout(Duration::from_secs(5)).unwrap()();
        }
        assert!(matches!(reply.try_recv(), Ok(InvokeResponse::Ok(_))));

        let (never_polled, interrupted) = batch();
        let (pending, reply) = dispatch("cancel_downloads", serde_json::json!({"cancelId":"id"}));
        tokio::spawn(pending).await.unwrap();
        dispatcher.shutdown();
        let InvokeResponse::Ok(body) = reply.try_recv().unwrap() else {
            panic!("exit discarded a queued reply");
        };
        assert!(body.deserialize::<bool>().unwrap());
        assert!(matches!(interrupted.try_recv(), Ok(InvokeResponse::Err(_))));
        thread::spawn(move || drop(never_polled)).join().unwrap();
        assert!(REPLIES.with_borrow(HashMap::is_empty));
        assert!(CHANNELS.with_borrow(HashMap::is_empty));
    }
}
