///
/// ATTENTION: AI-generated (by Claude Fable 5 on 'max' reasoning)
///
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use crate::ipc_dispatch::{emit, ProcessEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use shared_child::SharedChild;
use std::{
    io::{BufReader, Read, Write},
    process::{ChildStdin, ExitStatus},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_shellx::{process::Command, ShellExt};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

const OUTPUT_BATCH_BYTES: usize = 64 * 1024;
const TICK: Duration = Duration::from_millis(100);

#[derive(Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Program {
    // Command#create equivalent
    Path(String),
    // Command#sidecar equivalent
    Sidecar(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnSpec {
    token: String,
    program: Program,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    cwd: Option<PathBuf>,
    #[serde(default)]
    env: Option<HashMap<String, String>>,
    kind: String,
    #[serde(default)]
    meta: Value,
}

struct ProcessEntry {
    token: String,
    kind: String,
    meta: Value,
    child: Arc<SharedChild>,
    stdin: Arc<AsyncMutex<ChildStdin>>,
}

#[derive(Default)]
pub struct ProcessRegistry(Mutex<HashMap<u32, ProcessEntry>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDto {
    token: String,
    pid: u32,
    kind: String,
    meta: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputPayload {
    token: String,
    pid: u32,
    stream: &'static str,
    lines: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorPayload {
    token: String,
    pid: u32,
    message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitPayload {
    token: String,
    pid: u32,
    kind: String,
    code: Option<i32>,
    signal: Option<i32>,
}

fn into_line(bytes: &[u8]) -> String {
    let mut line = String::from_utf8_lossy(bytes).into_owned();
    line.truncate(line.trim_end_matches(['\r', '\n']).len());
    line
}

async fn flush_output<R: tauri::Runtime>(
    app: &'static AppHandle<R>,
    token: &str,
    pid: u32,
    stdout: &mut Vec<String>,
    stderr: &mut Vec<String>,
) {
    for (stream, pending) in [("stdout", stdout), ("stderr", stderr)] {
        if pending.is_empty() {
            continue;
        }

        let _ = emit(
            app,
            ProcessEvent::Output,
            OutputPayload {
                token: token.to_owned(),
                pid,
                stream,
                lines: std::mem::take(pending),
            },
        )
        .await;
    }
}

async fn emit_error<R: tauri::Runtime>(
    app: &'static AppHandle<R>,
    token: &str,
    pid: u32,
    message: String,
) {
    let _ = emit(
        app,
        ProcessEvent::Error,
        ErrorPayload {
            token: token.to_owned(),
            pid,
            message,
        },
    )
    .await;
}

pub async fn spawn_process<R: tauri::Runtime>(
    app: &'static AppHandle<R>,
    spec: SpawnSpec,
) -> Result<ProcessDto, String> {
    let command = build_command(app, spec.program, spec.args, spec.cwd, spec.env)?;
    let child = Arc::new(SharedChild::spawn(&mut command.into()).map_err(|e| e.to_string())?);
    let pid = child.id();
    let stdin = Arc::new(AsyncMutex::new(child.take_stdin().expect("piped stdin")));
    let output = ProcessOutput::start(&child).map_err(|e| {
        let _ = child.kill();
        let _ = child.wait();
        e.to_string()
    })?;

    let dto = ProcessDto {
        token: spec.token.clone(),
        pid,
        kind: spec.kind.clone(),
        meta: spec.meta.clone(),
    };

    app.state::<ProcessRegistry>().0.lock().unwrap().insert(
        pid,
        ProcessEntry {
            token: spec.token.clone(),
            kind: spec.kind,
            meta: spec.meta,
            child,
            stdin,
        },
    );

    tauri::async_runtime::spawn(forward_events(
        app,
        spec.token,
        pid,
        dto.kind.clone(),
        output,
    ));
    Ok(dto)
}

async fn forward_events<R: tauri::Runtime>(
    app: &'static AppHandle<R>,
    token: String,
    pid: u32,
    kind: String,
    mut output: ProcessOutput,
) {
    let mut stdout_pending: Vec<String> = Vec::new();
    let mut stderr_pending: Vec<String> = Vec::new();

    let mut interval = tokio::time::interval(TICK);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut pending_bytes = 0;
    loop {
        let error = tokio::select! {
            event = output.next() => match event {
                Some((stream, Ok(line))) => {
                    pending_bytes += line.len() + 1;
                    if stream == "stdout" { stdout_pending.push(line); } else { stderr_pending.push(line); }
                    if pending_bytes < OUTPUT_BATCH_BYTES { continue; }
                    None
                }
                Some((_, Err(message))) => Some(message),
                None => break,
            },
            _ = interval.tick(), if pending_bytes > 0 => None,
        };
        flush_output(app, &token, pid, &mut stdout_pending, &mut stderr_pending).await;
        pending_bytes = 0;
        if let Some(message) = error {
            emit_error(app, &token, pid, message).await;
        }
    }
    flush_output(app, &token, pid, &mut stdout_pending, &mut stderr_pending).await;
    let status = output.status.take().expect("output ends after child exit");
    drop(output);
    app.state::<ProcessRegistry>().remove_exited(pid, &token);
    let (code, signal) = match status {
        Ok(status) => {
            #[cfg(unix)]
            let signal = std::os::unix::process::ExitStatusExt::signal(&status);
            #[cfg(not(unix))]
            let signal = None;
            (status.code(), signal)
        }
        Err(message) => {
            emit_error(app, &token, pid, message).await;
            (None, None)
        }
    };
    let _ = emit(
        app,
        ProcessEvent::Exited,
        ExitPayload {
            token,
            pid,
            kind,
            code,
            signal,
        },
    )
    .await;
}

#[tauri::command]
pub fn list_processes(registry: State<'_, ProcessRegistry>) -> Vec<ProcessDto> {
    registry
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|(pid, e)| ProcessDto {
            token: e.token.clone(),
            pid: *pid,
            kind: e.kind.clone(),
            meta: e.meta.clone(),
        })
        .collect()
}

#[tauri::command]
pub fn kill_process(registry: State<'_, ProcessRegistry>, pid: u32) -> Result<(), String> {
    let child = registry
        .0
        .lock()
        .unwrap()
        .get(&pid)
        .map(|entry| entry.child.clone())
        .ok_or_else(|| format!("no managed process with pid {pid}"))?;
    child.kill().map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum StdinData {
    Text(String),
    Bytes(Vec<u8>),
}

pub async fn write_process(
    registry: &ProcessRegistry,
    pid: u32,
    data: StdinData,
) -> Result<(), String> {
    let stdin = registry
        .0
        .lock()
        .unwrap()
        .get(&pid)
        .map(|entry| entry.stdin.clone())
        .ok_or_else(|| format!("no managed process with pid {pid}"))?;
    let mut stdin = stdin.lock_owned().await;
    tokio::task::spawn_blocking(move || match data {
        StdinData::Text(s) => stdin.write_all(s.as_bytes()),
        StdinData::Bytes(b) => stdin.write_all(&b),
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpec {
    program: Program,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    cwd: Option<PathBuf>,
    #[serde(default)]
    env: Option<HashMap<String, String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    code: Option<i32>,
    success: bool,
    stdout: String,
    stderr: String,
}

pub async fn run_process<R: tauri::Runtime>(
    app: &AppHandle<R>,
    spec: RunSpec,
) -> Result<RunResult, String> {
    let command = build_command(app, spec.program, spec.args, spec.cwd, spec.env)?;
    let output = command.output().await.map_err(|e| e.to_string())?;

    Ok(RunResult {
        code: output.status.code(),
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

fn build_command<R: tauri::Runtime>(
    app: &AppHandle<R>,
    program: Program,
    args: Vec<String>,
    cwd: Option<PathBuf>,
    env: Option<HashMap<String, String>>,
) -> Result<Command, String> {
    let mut command = match program {
        Program::Path(program) => app.shell().command(program),
        Program::Sidecar(name) => app.shell().sidecar(name).map_err(|e| e.to_string())?,
    }
    .args(args);
    if let Some(cwd) = cwd {
        command = command.current_dir(cwd);
    }
    if let Some(env) = env {
        command = command.envs(env);
    }
    Ok(command)
}

type OutputLine = (&'static str, Result<String, String>);

const PIPE_DRAIN: Duration = Duration::from_millis(200);
const MAX_POST_EXIT_BYTES: usize = 1024 * 1024;

struct PostExitDrain {
    pre_queued: VecDeque<OutputLine>,
    wait_remaining: Duration,
    bytes_remaining: usize,
}

// An interval tick can cancel the receive. Charge that wait before flushing output.
struct PipeWait<'a> {
    remaining: &'a mut Duration,
    started: tokio::time::Instant,
}

impl Drop for PipeWait<'_> {
    fn drop(&mut self) {
        *self.remaining = self.remaining.saturating_sub(self.started.elapsed());
    }
}

impl PostExitDrain {
    async fn next(&mut self, lines: &mut mpsc::Receiver<OutputLine>) -> Option<OutputLine> {
        if let Some(line) = self.pre_queued.pop_front() {
            return Some(line);
        }
        if self.bytes_remaining == 0 {
            lines.close();
            return None;
        }
        let line = match lines.try_recv() {
            Ok(line) => line,
            Err(mpsc::error::TryRecvError::Disconnected) => return None,
            Err(mpsc::error::TryRecvError::Empty) => {
                let wait = self.wait_remaining;
                if wait.is_zero() {
                    lines.close();
                    lines.try_recv().ok()
                } else {
                    let _wait = PipeWait {
                        remaining: &mut self.wait_remaining,
                        started: tokio::time::Instant::now(),
                    };
                    tokio::select! {
                        biased;
                        line = lines.recv() => line,
                        _ = tokio::time::sleep(wait) => {
                            lines.close();
                            lines.try_recv().ok()
                        }
                    }
                }?
            }
        };
        let (Ok(text) | Err(text)) = &line.1;
        self.bytes_remaining = self.bytes_remaining.saturating_sub(text.len() + 1);
        Some(line)
    }
}

struct ProcessOutput {
    lines: mpsc::Receiver<OutputLine>,
    exit: oneshot::Receiver<std::io::Result<ExitStatus>>,
    status: Option<Result<ExitStatus, String>>,
    drain: Option<PostExitDrain>,
}

impl ProcessOutput {
    fn start(child: &Arc<SharedChild>) -> std::io::Result<Self> {
        let (tx, lines) = mpsc::channel(32);
        read_pipe(
            child.take_stdout().expect("piped stdout"),
            tx.clone(),
            "stdout",
        )?;
        read_pipe(child.take_stderr().expect("piped stderr"), tx, "stderr")?;
        let (done, exit) = oneshot::channel();
        let child = child.clone();
        std::thread::Builder::new()
            .name("child-wait".into())
            .spawn(move || {
                let _ = done.send(child.wait());
            })?;
        Ok(Self {
            lines,
            exit,
            status: None,
            drain: None,
        })
    }

    async fn next(&mut self) -> Option<OutputLine> {
        if self.status.is_none() {
            let status = tokio::select! {
                biased;
                status = &mut self.exit => status,
                line = self.lines.recv() => match line {
                    Some(line) => return Some(line),
                    None => (&mut self.exit).await,
                },
            };
            self.status = Some(
                status
                    .map_err(|e| e.to_string())
                    .and_then(|s| s.map_err(|e| e.to_string())),
            );
        }
        let drain = self.drain.get_or_insert_with(|| {
            // A pipe reader can refill each slot as soon as try_recv frees it.
            let occupied = self.lines.max_capacity() - self.lines.capacity();
            let mut pre_queued = VecDeque::new();
            for _ in 0..occupied {
                let Ok(line) = self.lines.try_recv() else { break };
                pre_queued.push_back(line);
            }
            PostExitDrain {
                pre_queued,
                wait_remaining: PIPE_DRAIN,
                bytes_remaining: MAX_POST_EXIT_BYTES,
            }
        });
        drain.next(&mut self.lines).await
    }
}

fn read_pipe(
    pipe: impl Read + Send + 'static,
    tx: mpsc::Sender<OutputLine>,
    stream: &'static str,
) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name(format!("child-{stream}"))
        .spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut bytes = Vec::new();
            loop {
                bytes.clear();
                let line = match tauri::utils::io::read_line(&mut reader, &mut bytes) {
                    Ok(0) => break,
                    Ok(_) => Ok(into_line(&bytes)),
                    Err(e) => Err(e.to_string()),
                };
                let failed = line.is_err();
                if tx.blocking_send((stream, line)).is_err() || failed {
                    break;
                }
            }
        })?;
    Ok(())
}

impl ProcessRegistry {
    fn remove_exited(&self, pid: u32, token: &str) {
        let mut processes = self.0.lock().unwrap();
        if processes
            .get(&pid)
            .is_some_and(|entry| entry.token == token)
        {
            processes.remove(&pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc_dispatch::{
        tests::{invoke, queued_dispatcher},
        MAX_OUTPUT_BATCHES,
    };
    use tauri::{
        ipc::InvokeResponse,
        test::{mock_builder, mock_context, noop_assets, MockRuntime},
        Listener,
    };

    fn listen_for_process_events(
        app: &AppHandle<MockRuntime>,
        sent: &std::sync::mpsc::Sender<String>,
    ) {
        for event in ["process-output", "process-error", "process-exited"] {
            let sent = sent.clone();
            app.listen(event, move |message| {
                let payload: Value = serde_json::from_str(message.payload()).unwrap();
                match event {
                    "process-output" => {
                        for line in payload["lines"].as_array().unwrap() {
                            sent.send(line.as_str().unwrap().trim_end().to_owned())
                                .unwrap();
                        }
                    }
                    "process-error" => sent
                        .send(payload["message"].as_str().unwrap().into())
                        .unwrap(),
                    _ => sent.send(event.into()).unwrap(),
                }
            });
        }
    }

    #[tokio::test]
    async fn backpressured_output_yields_to_a_reply_and_delivers_all_trailing_lines() {
        static APP: std::sync::OnceLock<AppHandle<MockRuntime>> = std::sync::OnceLock::new();
        let (dispatcher, tasks, workers) = queued_dispatcher();
        let app = mock_builder()
            .manage(ProcessRegistry::default())
            .manage(dispatcher)
            .invoke_handler(crate::bind_at_dispatch(&APP, |_| false))
            .build(mock_context(noop_assets()))
            .unwrap();
        let handle = APP.get_or_init(|| app.handle().clone());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let (sent, received) = std::sync::mpsc::channel();
        listen_for_process_events(handle, &sent);

        let (tx, lines) = mpsc::channel(32);
        let padding = " ".repeat(OUTPUT_BATCH_BYTES);
        for i in 0..=MAX_OUTPUT_BATCHES {
            tx.try_send(("stdout", Ok(format!("{i}{padding}"))))
                .unwrap();
        }
        let count = MAX_OUTPUT_BATCHES + 1 + lines.max_capacity() * 2;
        let trailing = (MAX_OUTPUT_BATCHES + 1..count)
            .map(|i| format!("{i}\n"))
            .collect::<String>();
        read_pipe(std::io::Cursor::new(trailing), tx, "stdout").unwrap();
        let (done, exit) = oneshot::channel();
        done.send(Ok(ExitStatus::default())).unwrap();
        let output = ProcessOutput {
            lines,
            exit,
            status: None,
            drain: None,
        };
        let mut forward = std::pin::pin!(forward_events(
            handle,
            "token".into(),
            1,
            "test".into(),
            output
        ));
        assert!(futures_util::poll!(&mut forward).is_pending());

        tokio::time::sleep(PIPE_DRAIN).await;
        invoke(
            window.as_ref(),
            "hash_request_md5",
            b"abc".to_vec().into(),
            move |reply| {
                let InvokeResponse::Ok(body) = reply else {
                    panic!("hash failed")
                };
                sent.send(body.deserialize::<String>().unwrap()).unwrap();
            },
        );
        workers.try_recv().unwrap().await;
        tasks.try_recv().unwrap()();
        assert_eq!(
            received.try_recv().unwrap(),
            "900150983cd24fb0d6963f7d28e17f72"
        );
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            (0..MAX_OUTPUT_BATCHES)
                .map(|i| i.to_string())
                .collect::<Vec<_>>()
        );

        tokio::time::timeout(Duration::from_secs(3), forward)
            .await
            .unwrap();
        tasks.try_recv().unwrap()();
        let remaining = (MAX_OUTPUT_BATCHES..count)
            .map(|i| i.to_string())
            .chain(std::iter::once("process-exited".into()));
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            remaining.collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn pipe_error_is_delivered_while_the_child_is_running() {
        static APP: std::sync::OnceLock<AppHandle<MockRuntime>> = std::sync::OnceLock::new();
        let (dispatcher, tasks, _workers) = queued_dispatcher();
        let app = mock_builder()
            .manage(ProcessRegistry::default())
            .manage(dispatcher)
            .build(mock_context(noop_assets()))
            .unwrap();
        let handle = APP.get_or_init(|| app.handle().clone());
        let (sent, received) = std::sync::mpsc::channel();
        listen_for_process_events(handle, &sent);

        let (tx, lines) = mpsc::channel(2);
        let (done, exit) = oneshot::channel();
        let output = ProcessOutput {
            lines,
            exit,
            status: None,
            drain: None,
        };
        let mut forward = std::pin::pin!(forward_events(
            handle,
            "token".into(),
            1,
            "test".into(),
            output
        ));
        tx.try_send(("stderr", Ok("before error".into()))).unwrap();
        tx.try_send(("stderr", Err("pipe failed".into()))).unwrap();
        assert!(futures_util::poll!(&mut forward).is_pending());
        tasks.try_recv().unwrap()();
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            ["before error", "pipe failed"]
        );

        tx.try_send(("stdout", Ok("still running".into()))).unwrap();
        drop(tx);
        done.send(Err(std::io::Error::other("wait failed")))
            .unwrap();
        forward.await;
        tasks.try_recv().unwrap()();
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            ["still running", "wait failed", "process-exited"]
        );
    }

    #[tokio::test]
    async fn expired_drain_delivers_all_queued_lines() {
        let (tx, lines) = mpsc::channel(2);
        let mut output = ProcessOutput {
            lines,
            exit: oneshot::channel().1,
            status: Some(Err("child wait failed".into())),
            drain: None,
        };
        tx.try_send(("stdout", Ok("last message".into()))).unwrap();
        tx.try_send(("stderr", Ok("crash details".into()))).unwrap();
        assert_eq!(
            output.next().await.unwrap(),
            ("stdout", Ok("last message".into()))
        );
        assert_eq!(
            output.next().await.unwrap(),
            ("stderr", Ok("crash details".into()))
        );
        let mut idle = std::pin::pin!(output.next());
        assert!(futures_util::poll!(&mut idle).is_pending());
        assert!(tokio::time::timeout(Duration::from_secs(3), idle)
            .await
            .unwrap()
            .is_none());
        assert!(tx.is_closed());
    }

    #[tokio::test]
    async fn post_exit_drain_preserves_diagnostic_after_large_pipe_record() {
        let (tx, lines) = mpsc::channel(1);
        tx.try_send(("stdout", Ok("ready".into()))).unwrap();
        let record = "x".repeat(512 * 1024);
        let trailing = format!("{record}\ndiagnostic\n");
        read_pipe(std::io::Cursor::new(trailing), tx, "stdout").unwrap();
        let mut output = ProcessOutput {
            lines,
            exit: oneshot::channel().1,
            status: Some(Ok(ExitStatus::default())),
            drain: None,
        };
        assert_eq!(output.next().await.unwrap().1, Ok("ready".into()));
        assert_eq!(output.next().await.unwrap().1, Ok(record));
        assert_eq!(output.next().await.unwrap().1, Ok("diagnostic".into()));
        assert!(output.next().await.is_none());
    }

    #[tokio::test]
    async fn post_exit_byte_budget_exempts_prequeued_lines_and_charges_empty_lines_and_errors() {
        let (tx, lines) = mpsc::channel(3);
        let mut output = ProcessOutput {
            lines,
            exit: oneshot::channel().1,
            status: Some(Ok(ExitStatus::default())),
            drain: None,
        };
        let prequeued = "a".repeat(MAX_POST_EXIT_BYTES + 1);
        tx.try_send(("stdout", Ok(prequeued.clone()))).unwrap();
        assert_eq!(output.next().await.unwrap().1, Ok(prequeued));

        let error = "b".repeat(MAX_POST_EXIT_BYTES - 2);
        tx.try_send(("stderr", Err(error.clone()))).unwrap();
        tx.try_send(("stdout", Ok(String::new()))).unwrap();
        tx.try_send(("stdout", Ok("over budget".into()))).unwrap();
        assert_eq!(output.next().await.unwrap().1, Err(error));
        assert_eq!(output.next().await.unwrap().1, Ok(String::new()));
        assert!(output.next().await.is_none());
        assert!(tx.is_closed());
    }

    #[tokio::test]
    async fn post_exit_wait_charges_canceled_receives_and_excludes_time_between_calls() {
        let (tx, lines) = mpsc::channel(1);
        let mut output = ProcessOutput {
            lines,
            exit: oneshot::channel().1,
            status: Some(Ok(ExitStatus::default())),
            drain: None,
        };
        tx.try_send(("stdout", Ok("ready".into()))).unwrap();
        assert_eq!(output.next().await.unwrap().1, Ok("ready".into()));
        tokio::time::sleep(PIPE_DRAIN).await;
        {
            let mut receive = std::pin::pin!(output.next());
            assert!(futures_util::poll!(&mut receive).is_pending());
            tokio::time::sleep(PIPE_DRAIN).await;
        }
        assert_eq!(
            futures_util::poll!(std::pin::pin!(output.next())),
            std::task::Poll::Ready(None)
        );
        assert!(tx.is_closed());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn inherited_pipe_does_not_hold_direct_child_exit() {
        use std::process::Stdio;
        let temp = tempfile::tempdir().unwrap();
        let fifo = temp.path().join("release");
        assert!(std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "cat < \"$1\" & echo ready; exit 7", "test"])
            .arg(&fifo)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let child = Arc::new(SharedChild::spawn(&mut cmd).unwrap());
        let mut output = ProcessOutput::start(&child).unwrap();
        let mut lines = Vec::new();
        let drain = tokio::time::timeout(Duration::from_secs(3), async {
            while let Some((_, line)) = output.next().await {
                lines.push(line.unwrap());
            }
        })
        .await;
        drop(std::fs::OpenOptions::new().write(true).open(fifo).unwrap());
        drain.unwrap();
        assert_eq!(lines, ["ready"]);
        assert_eq!(output.status.unwrap().unwrap().code(), Some(7));
    }

    #[cfg(unix)]
    #[test]
    fn active_inherited_pipes_release_the_process_registry_and_report_exit() {
        use std::{os::fd::AsFd, os::unix::process::CommandExt, process::Stdio, time::Instant};

        struct ProcessGroup(i32);
        impl Drop for ProcessGroup {
            fn drop(&mut self) {
                // The shell leads a private group containing its background writer and any sleep.
                unsafe { libc::kill(-self.0, libc::SIGKILL) };
            }
        }

        static APP: std::sync::OnceLock<AppHandle<MockRuntime>> = std::sync::OnceLock::new();
        let (dispatcher, tasks, _workers) = queued_dispatcher();
        let app = mock_builder()
            .manage(ProcessRegistry::default())
            .manage(dispatcher)
            .build(mock_context(noop_assets()))
            .unwrap();
        let handle = APP.get_or_init(|| app.handle().clone());
        let registry = handle.state::<ProcessRegistry>();
        let (sent, received) = std::sync::mpsc::channel();
        let ready = sent.clone();
        app.listen("process-output", move |event| {
            let payload: Value = serde_json::from_str(event.payload()).unwrap();
            if payload["lines"]
                .as_array()
                .unwrap()
                .iter()
                .any(|line| line == "ready")
            {
                ready.send(None).unwrap();
            }
        });
        app.listen("process-exited", move |event| {
            let payload: Value = serde_json::from_str(event.payload()).unwrap();
            sent.send(Some(payload["code"].as_i64().unwrap())).unwrap();
        });

        for script in [
            "while true; do echo tick; sleep 0.05; done & echo ready; exit 7",
            "yes & echo ready; exit 7",
        ] {
            let child = std::process::Command::new("sh")
                .args(["-c", script])
                .process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let pid = child.id();
            let group = ProcessGroup(pid.try_into().unwrap());
            // Keep the pipe open so closing the production reader cannot terminate yes via SIGPIPE.
            let _reader = child
                .stdout
                .as_ref()
                .unwrap()
                .as_fd()
                .try_clone_to_owned()
                .unwrap();
            let child = Arc::new(SharedChild::new(child).unwrap());
            let output = ProcessOutput::start(&child).unwrap();
            registry.0.lock().unwrap().insert(
                pid,
                ProcessEntry {
                    token: script.into(),
                    kind: "test".into(),
                    meta: Value::Null,
                    stdin: Arc::new(AsyncMutex::new(child.take_stdin().unwrap())),
                    child,
                },
            );
            let deadline = Instant::now() + Duration::from_secs(2);
            tauri::async_runtime::spawn(forward_events(
                handle,
                script.into(),
                pid,
                "test".into(),
                output,
            ));
            for expected in [None, Some(7)] {
                loop {
                    if let Ok(event) = received.try_recv() {
                        assert_eq!(event, expected, "{script}");
                        break;
                    }
                    tasks
                        .recv_timeout(
                            deadline
                                .checked_duration_since(Instant::now())
                                .expect("process exit deadline expired"),
                        )
                        .expect("timed out waiting for process events")();
                }
            }
            assert!(Instant::now() <= deadline, "{script}");
            assert!(!registry.0.lock().unwrap().contains_key(&pid));
            assert_eq!(unsafe { libc::kill(-group.0, 0) }, 0, "{script}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_matching_exit_removes_process() {
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "exit 0"])
            .stdin(std::process::Stdio::piped());
        let child = Arc::new(SharedChild::spawn(&mut cmd).unwrap());
        let pid = child.id();
        let registry = ProcessRegistry::default();
        registry.0.lock().unwrap().insert(
            pid,
            ProcessEntry {
                token: "new".into(),
                kind: "test".into(),
                meta: Value::Null,
                stdin: Arc::new(AsyncMutex::new(child.take_stdin().unwrap())),
                child: child.clone(),
            },
        );
        child.wait().unwrap();
        registry.remove_exited(pid, "old");
        assert!(registry.0.lock().unwrap().contains_key(&pid));
        registry.remove_exited(pid, "new");
        assert!(registry.0.lock().unwrap().is_empty());
    }
}
