//! Transcribing a memo's audio with whisper.cpp (PRD §15), as `packages/node-files` does for the NAS server and the
//! CLI: finding `whisper-cli`, `ffmpeg` and a model, converting the audio to 16 kHz mono WAV, and reading the JSON
//! whisper writes. The page names the audio by its path in the open folder and writes the text itself, through its
//! version checks.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{MAIN_SEPARATOR, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::folder_store::FolderStore;
use crate::paths::Env;
use crate::{disk, lock};

/// What Transcribe says when a piece is missing (`TRANSCRIBE_NEEDS` in `packages/core`).
const NEEDS: &str = "Transcription needs whisper-cli, ffmpeg and a model. See docs/guides/transcription.md.";
const CANCELLED: &str = "Transcription was cancelled.";
/// Where Homebrew puts tools, looked at after `PATH`: an app opened from Finder has a short one.
const TOOL_FOLDERS: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];
const DEFAULT_MODEL: &str = ".cache/voxlet/ggml-large-v3-turbo.bin";

/// Paths set in Settings. Only absolute ones count; without one the tool is looked for.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    whisper_cli: String,
    ffmpeg: String,
    model: String,
}

#[derive(Debug, PartialEq)]
struct Tools {
    whisper_cli: PathBuf,
    ffmpeg: PathBuf,
    model: PathBuf,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Transcript {
    /// One line for each segment.
    pub text: String,
    /// The language whisper detected, as its code (`en`); empty when it didn't say.
    pub language: String,
    /// The model's file name without `.bin`, for the metadata (PRD §3.2).
    pub model: String,
}

fn set(path: &str) -> Option<PathBuf> {
    Some(PathBuf::from(path.trim())).filter(|path| path.is_absolute())
}

#[cfg(unix)]
fn runnable(file: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(name) = std::ffi::CString::new(file.as_os_str().as_bytes()) else { return false };
    // SAFETY: `name` ends with a zero byte and lives through the call.
    file.is_file() && unsafe { libc::access(name.as_ptr(), libc::X_OK) } == 0
}

#[cfg(not(unix))]
fn runnable(file: &Path) -> bool {
    file.is_file()
}

fn find_tool(setting: &str, name: &str, env: &Env) -> Option<PathBuf> {
    if let Some(file) = set(setting) {
        return runnable(&file).then_some(file);
    }
    let path = env.get("PATH").map(String::as_str).unwrap_or_default();
    let folders = std::env::split_paths(path).filter(|folder| !folder.as_os_str().is_empty());
    let names = if cfg!(windows) { vec![format!("{name}.exe")] } else { vec![name.to_string()] };
    folders
        .chain(TOOL_FOLDERS.map(PathBuf::from))
        .flat_map(|folder| names.iter().map(move |name| folder.join(name)).collect::<Vec<_>>())
        .find(|file| runnable(file))
}

fn find_model(setting: &str, env: &Env) -> Option<PathBuf> {
    let readable = |file: &PathBuf| std::fs::File::open(file).is_ok() && file.is_file();
    if let Some(file) = set(setting) {
        return Some(file).filter(readable);
    }
    let named = env.get("VOXLET_WHISPER_MODEL").filter(|path| !path.is_empty()).map(PathBuf::from);
    let home = env.get(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|home| !home.is_empty());
    let usual = home.map(|home| Path::new(home).join(DEFAULT_MODEL));
    [named, usual].into_iter().flatten().find(readable)
}

fn find(settings: &Settings, env: &Env) -> Option<Tools> {
    Some(Tools {
        whisper_cli: find_tool(&settings.whisper_cli, "whisper-cli", env)?,
        ffmpeg: find_tool(&settings.ffmpeg, "ffmpeg", env)?,
        model: find_model(&settings.model, env)?,
    })
}

/// None when whisper-cli, ffmpeg and a model are all there; else what Transcribe says.
pub fn problem(settings: &Settings, env: &Env) -> Option<&'static str> {
    find(settings, env).is_none().then_some(NEEDS)
}

/// The percentage in one of `whisper-cli --print-progress`'s lines (`progress =  5%`), or None for any other line.
fn progress_in(line: &str) -> Option<u32> {
    line.match_indices("progress").find_map(|(at, word)| {
        let rest = line[at + word.len()..].trim_start().strip_prefix('=')?.trim_start();
        let digits = &rest[..rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len())];
        let percent = rest[digits.len()..].trim_start().starts_with('%');
        (percent && digits.len() <= 3).then(|| digits.parse().ok())?.map(|n: u32| n.min(100))
    })
}

/// The text and language in `whisper-cli -oj`'s JSON; None when it isn't that.
fn read_json(json: &[u8]) -> Option<(String, String)> {
    // A word split between two tokens can leave bytes that aren't UTF-8.
    let result: serde_json::Value = serde_json::from_str(&String::from_utf8_lossy(json)).ok()?;
    let segments = result["transcription"].as_array()?;
    let lines = segments.iter().filter_map(|s| s["text"].as_str()).map(str::trim).filter(|l| !l.is_empty());
    let text = lines.map(|line| format!("{line}\n")).collect();
    Some((text, result["result"]["language"].as_str().unwrap_or_default().into()))
}

fn model_name(model: &Path) -> String {
    let name = disk::base_name(model);
    let stem = name.len().checked_sub(4).filter(|at| name.is_char_boundary(*at)).map(|at| name.split_at(at));
    match stem {
        Some((stem, end)) if end.eq_ignore_ascii_case(".bin") => stem.into(),
        _ => name,
    }
}

/// Sends each line of a tool's output. Some tools redraw a line, which ends with a carriage return.
fn read_lines(mut output: impl Read, lines: &Sender<String>) {
    let (mut partial, mut buffer) = (Vec::new(), [0; 4096]);
    while let Ok(n @ 1..) = output.read(&mut buffer) {
        for byte in &buffer[..n] {
            if !matches!(byte, b'\n' | b'\r') {
                partial.push(*byte);
            } else if !partial.is_empty() {
                let _ = lines.send(String::from_utf8_lossy(&partial).into_owned());
                partial.clear();
            }
        }
    }
    if !partial.is_empty() {
        let _ = lines.send(String::from_utf8_lossy(&partial).into_owned());
    }
}

/// Asks a tool to stop, and cleans up after it without waiting here.
fn stop(mut child: Child) {
    #[cfg(unix)]
    if let Ok(pid) = i32::try_from(child.id()) {
        // SAFETY: the process is this app's child, not waited for yet, so the number is still its own.
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
    #[cfg(not(unix))]
    let _ = child.kill();
    std::thread::spawn(move || child.wait());
}

/// Runs a tool to the end; fails with its last lines of output when it does.
fn run(command: &mut Command, cancelled: &AtomicBool, progress: &dyn Fn(u32)) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let tool = disk::base_name(Path::new(command.get_program()));
    let failed = |e: std::io::Error| format!("{tool} failed: {e}");
    let mut child =
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(failed)?;
    let (sender, lines) = channel();
    let errors = sender.clone();
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    std::thread::spawn(move || stdout.map(|output| read_lines(output, &sender)));
    std::thread::spawn(move || stderr.map(|output| read_lines(output, &errors)));
    let mut last = Vec::new();
    loop {
        if cancelled.load(Ordering::SeqCst) {
            stop(child);
            return Err(CANCELLED.into());
        }
        match lines.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => match progress_in(&line) {
                Some(percent) => progress(percent),
                None if line.trim().is_empty() => {}
                None => {
                    last.push(line.trim().to_string());
                    if last.len() > 5 {
                        last.remove(0);
                    }
                }
            },
            Err(RecvTimeoutError::Timeout) => {}
            // Both ends of its output are closed, so it has ended, or will at once.
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    let status = child.wait().map_err(failed)?;
    if status.success() {
        return Ok(());
    }
    let code = status.code().map_or("a signal".into(), |code| format!("exit code {code}"));
    Err(format!("{tool} failed: {}", if last.is_empty() { code } else { last.join(" ") }))
}

/// A folder for one transcription, removed when it ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> std::io::Result<Self> {
        let folder = std::env::temp_dir().join(format!("voxlet-whisper-{}", disk::unique()));
        std::fs::create_dir(&folder)?;
        Ok(Self(folder))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(e) = std::fs::remove_dir_all(&self.0) {
            eprintln!("Couldn’t remove {}: {e}", self.0.display());
        }
    }
}

fn transcribe(
    audio: &Path,
    tools: &Tools,
    cancelled: &AtomicBool,
    progress: &dyn Fn(u32),
) -> Result<Transcript, String> {
    let scratch = Scratch::new().map_err(|e| e.to_string())?;
    let (wav, out) = (scratch.0.join("audio.wav"), scratch.0.join("transcript"));
    let mut ffmpeg = Command::new(&tools.ffmpeg);
    ffmpeg.args(["-nostdin", "-loglevel", "error", "-y", "-i"]).arg(audio);
    ffmpeg.args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]).arg(&wav);
    run(&mut ffmpeg, cancelled, &|_| {})?;
    progress(0);
    let mut whisper = Command::new(&tools.whisper_cli);
    whisper.arg("-m").arg(&tools.model).arg("-f").arg(&wav).args(["-l", "auto", "-oj", "-of"]);
    whisper.arg(&out).arg("-pp");
    run(&mut whisper, cancelled, progress)?;
    let json = std::fs::read(out.with_extension("json")).map_err(|e| e.to_string())?;
    let (text, language) = read_json(&json).ok_or("whisper-cli wrote something Voxlet can’t read.")?;
    Ok(Transcript { text, language, model: model_name(&tools.model) })
}

/// The transcriptions under way, by the page's names for them.
#[derive(Default)]
pub struct Transcriptions(Mutex<HashMap<String, Arc<AtomicBool>>>);

impl Transcriptions {
    /// Transcribes `audio`, a path in the open folder, telling `progress` the percentage as it goes.
    pub fn run(
        &self,
        job: &str,
        store: &FolderStore,
        audio: &str,
        settings: &Settings,
        env: &Env,
        progress: &dyn Fn(u32),
    ) -> Result<Transcript, String> {
        let tools = find(settings, env).ok_or(NEEDS)?;
        let file = store.resolve(audio).map_err(|e| e.message)?;
        let real = |path: &Path| std::fs::canonicalize(path).map_err(|e| e.to_string());
        let (root, file) = (real(&store.root)?, real(&file)?);
        if !file.starts_with(&root) || file.as_os_str().to_string_lossy().ends_with(MAIN_SEPARATOR) {
            return Err(format!("“{audio}” isn’t in the memo folder."));
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        lock(&self.0).insert(job.into(), cancelled.clone());
        let result = transcribe(&file, &tools, &cancelled, progress);
        lock(&self.0).remove(job);
        result
    }

    pub fn cancel(&self, job: &str) {
        if let Some(cancelled) = lock(&self.0).get(job) {
            cancelled.store(true, Ordering::SeqCst);
        }
    }

    /// Stops every job: the app is quitting, or the page that asked for them is gone. A whisper-cli left running would
    /// keep working for minutes.
    pub fn stop_all(&self) {
        for cancelled in lock(&self.0).values() {
            cancelled.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_whispers_json() {
        let json = r#"{"result":{"language":"en"},"transcription":[{"text":" Hello. "},{"text":" "},{"text":"Bye."},{}]}"#;
        assert_eq!(read_json(json.as_bytes()), Some(("Hello.\nBye.\n".into(), "en".into())));
        assert_eq!(read_json(br#"{"transcription":[]}"#), Some((String::new(), String::new())));
        assert_eq!(read_json(br#"{"transcription":3}"#), None);
        assert_eq!(read_json(b"{"), None);
    }

    #[test]
    fn reads_whispers_progress() {
        let line = "whisper_print_progress_callback: progress =  45%";
        assert_eq!(progress_in(line), Some(45));
        assert_eq!(progress_in("progress = 250%"), Some(100));
        for other in ["progress = 5", "45%", "progress = x%", "progress = 1234%"] {
            assert_eq!(progress_in(other), None, "{other}");
        }
    }

    #[test]
    fn names_the_model_for_the_metadata() {
        assert_eq!(model_name(Path::new("/m/ggml-base.en.BIN")), "ggml-base.en");
        assert_eq!(model_name(Path::new("/m/é")), "é");
    }

    /// Tools that are shell scripts, in the way of `test/fake-whisper`.
    #[cfg(unix)]
    mod with_tools {
        use super::*;
        use crate::testing::{TempDir, temp_dir};
        use std::os::unix::fs::PermissionsExt;
        use std::time::Instant;

        fn tool(temp: &TempDir, name: &str, script: &str) {
            let file = temp.file(&format!("bin/{name}"), format!("#!/bin/sh\n{script}\n"));
            std::fs::set_permissions(file, PermissionsExt::from_mode(0o755)).unwrap();
        }

        /// A folder with a memo, the tools on its PATH and a model where it usually is.
        fn setup(whisper: &str) -> (TempDir, FolderStore, Env) {
            let temp = temp_dir();
            tool(&temp, "ffmpeg", r#"for last; do :; done; cp "$6" "$last""#);
            tool(&temp, "whisper-cli", whisper);
            temp.file(&format!("home/{DEFAULT_MODEL}"), "");
            temp.file("Memos/a.webm", "audio");
            let at = |name: &str| temp.path().join(name).to_string_lossy().into_owned();
            let path = format!("{}:/bin:/usr/bin", at("bin"));
            let env = Env::from([("PATH".into(), path), ("HOME".into(), at("home"))]);
            let store = FolderStore::new(temp.path().join("Memos"));
            (temp, store, env)
        }

        fn run(store: &FolderStore, env: &Env, audio: &str) -> (Result<Transcript, String>, Vec<u32>) {
            let heard = Mutex::new(Vec::new());
            let note = |percent| lock(&heard).push(percent);
            let done = Transcriptions::default().run("j1", store, audio, &Settings::default(), env, &note);
            (done, heard.into_inner().unwrap())
        }

        const TALKS: &str = r#"[ "$(cat "$4")" = audio ] || exit 9
echo "progress = 50%" >&2
echo '{"result":{"language":"en"},"transcription":[{"text":" Hi "}]}' > "$9.json""#;

        #[test]
        fn converts_transcribes_and_reports_progress() {
            let (_temp, store, env) = setup(TALKS);
            let (done, heard) = run(&store, &env, "a.webm");
            let model = "ggml-large-v3-turbo".into();
            assert_eq!(done, Ok(Transcript { text: "Hi\n".into(), language: "en".into(), model }));
            assert_eq!(heard, [0, 50]);
        }

        #[test]
        fn a_tool_that_fails_is_named_with_its_last_words() {
            let (_temp, store, env) = setup("echo one; echo; echo two >&2; exit 3");
            let e = run(&store, &env, "a.webm").0.unwrap_err();
            assert!(
                ["whisper-cli failed: one two", "whisper-cli failed: two one"].contains(&e.as_str()),
                "{e}"
            );
            let (_temp, store, env) = setup("exit 3");
            assert_eq!(run(&store, &env, "a.webm").0.unwrap_err(), "whisper-cli failed: exit code 3");
            let (_temp, store, env) = setup(r#"echo nope > "$9.json""#);
            let said = "whisper-cli wrote something Voxlet can’t read.";
            assert_eq!(run(&store, &env, "a.webm").0.unwrap_err(), said);
        }

        #[test]
        fn cancelling_answers_at_once_and_stops_the_tool() {
            let (temp, store, env) =
                setup(r#"trap 'echo > "$0.stopped"; exit' TERM; echo > "$0.ready"; sleep 30 & wait"#);
            let jobs = Transcriptions::default();
            let started = Instant::now();
            std::thread::scope(|scope| {
                scope.spawn(|| {
                    // Stopped any sooner, the tool couldn't say so.
                    let ready = temp.path().join("bin/whisper-cli.ready");
                    while !ready.exists() && started.elapsed() < Duration::from_secs(8) {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    jobs.cancel("j2");
                    jobs.cancel("j1");
                });
                let done = jobs.run("j1", &store, "a.webm", &Settings::default(), &env, &|_| {});
                assert_eq!(done.unwrap_err(), CANCELLED);
            });
            assert!(started.elapsed() < Duration::from_secs(10));
            let stopped = temp.path().join("bin/whisper-cli.stopped");
            while !stopped.exists() {
                assert!(started.elapsed() < Duration::from_secs(20));
                std::thread::sleep(Duration::from_millis(20));
            }
            assert!(lock(&jobs.0).is_empty());
        }

        #[test]
        fn only_audio_in_the_memo_folder_is_read() {
            let (temp, store, env) = setup(TALKS);
            let outside = temp.file("secret.webm", "audio");
            std::os::unix::fs::symlink(outside, store.root.join("link.webm")).unwrap();
            for bad in ["../secret.webm", "link.webm"] {
                let said = format!("“{bad}” isn’t in the memo folder.");
                assert_eq!(run(&store, &env, bad).0.unwrap_err(), said);
            }
        }

        #[test]
        fn looks_for_the_tools_unless_settings_name_them() {
            let (temp, _store, env) = setup(TALKS);
            let mut settings = Settings::default();
            assert_eq!(problem(&settings, &env), None);
            // A path that isn't absolute doesn't count.
            settings.ffmpeg = " ffmpeg ".into();
            assert_eq!(problem(&settings, &env), None);
            settings.ffmpeg = temp.path().join("none").to_string_lossy().into();
            assert_eq!(problem(&settings, &env), Some(NEEDS));
            settings.ffmpeg = temp.file("not-runnable", "").to_string_lossy().into();
            assert_eq!(problem(&settings, &env), Some(NEEDS));
            let model = temp.file("my.bin", "").to_string_lossy().into_owned();
            let mut env = env;
            env.remove("HOME");
            assert_eq!(problem(&Settings::default(), &env), Some(NEEDS));
            env.insert("VOXLET_WHISPER_MODEL".into(), model);
            assert_eq!(problem(&Settings::default(), &env), None);
        }
    }
}
