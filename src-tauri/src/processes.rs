///
/// ATTENTION: AI-generated (by Claude Fable 5 on 'max' reasoning)
///
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use crate::ipc_dispatch::emit;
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
            "process-output",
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
        "process-error",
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
        "process-exited",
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

struct ProcessOutput {
    lines: mpsc::Receiver<OutputLine>,
    exit: oneshot::Receiver<std::io::Result<ExitStatus>>,
    status: Option<Result<ExitStatus, String>>,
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
        tokio::select! {
            biased;
            line = self.lines.recv() => line,
            _ = tokio::time::sleep(PIPE_DRAIN) => {
                self.lines.close();
                self.lines.recv().await
            }
        }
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
        let first = (0..MAX_OUTPUT_BATCHES)
            .map(|i| i.to_string())
            .chain(std::iter::once("900150983cd24fb0d6963f7d28e17f72".into()));
        assert_eq!(
            received.try_iter().collect::<Vec<_>>(),
            first.collect::<Vec<_>>()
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
