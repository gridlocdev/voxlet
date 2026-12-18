//! Voxlet desktop (PRD §18): one window running the web build. The page reaches the disk and the system only through
//! `voxletNative` (bridge.js), which calls the commands below.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(debug_assertions)]
mod checks;
mod closing;
#[cfg(target_os = "macos")]
mod core_audio;
mod disk;
mod electron_import;
mod folder_store;
mod folders;
#[cfg(target_os = "macos")]
mod mac;
mod menu;
mod mic;
mod nas;
mod paths;
mod sleep;
mod system_audio;
#[cfg(test)]
mod testing;
mod whisper;
mod window;
mod window_state;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use closing::{Act, Answer, CloseHandshake};
use folder_store::WriteOptions;
use folders::{FolderInfo, Folders};
use paths::{DataPaths, DefaultParent, Env};

/// How long a closing window waits for the page to answer. One that says it is saving a recording is waited for
/// without a limit (PRD §5.4).
const CLOSE_WAIT: Duration = Duration::from_secs(15);
/// How long WebKit may take to put the page's last `localStorage` writes on disk (it gathers them for half a second).
/// They are lost if its processes end first: a setting changed just before.
const STORAGE_WAIT: Duration = Duration::from_secs(1);

/// Native UI a headless run would have shown, for the checks to read instead.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadlessLog {
    /// Links and System Settings panes that would have opened.
    pub opened: Vec<String>,
    /// Dialogs and permission questions that would have been shown.
    pub dialogs: Vec<String>,
    /// How often the window would have come to the front.
    pub shows: u32,
    /// What the mouse did on the title bar.
    pub title_bar: Vec<String>,
    /// The folder the next Open Memo Folder dialog answers with; none is Cancel.
    pub choose_folder: Option<PathBuf>,
    /// The system audio is refused, as when the user says no.
    pub refuse_system_audio: bool,
    /// The microphone is granted, to the tone that stands in for it (`e2e/quiet.js`).
    pub allow_microphone: bool,
    /// The microphones the app says are connected; None when the page should look itself.
    pub microphones: Option<Vec<String>>,
}

/// The way out of the app (PRD §5.4).
#[derive(Default)]
struct Leaving {
    /// The app quits when the window has closed, rather than staying open without one, as Mac apps do.
    quitting: AtomicBool,
    /// The system asked (the Dock's Quit, logging out, shutting down) and waits for an answer.
    #[cfg(target_os = "macos")]
    system_waits: AtomicBool,
    window: Mutex<CloseHandshake>,
    /// The window is hidden and only its storage is waited for.
    ending: AtomicBool,
    /// The app was opened again meanwhile, so a new window follows.
    reopen: AtomicBool,
}

pub struct Desktop {
    pub headless: bool,
    env: Env,
    pub paths: DataPaths,
    pub default_parent: DefaultParent,
    folders: Folders,
    transcriptions: whisper::Transcriptions,
    system_audio: system_audio::SystemAudio,
    pub log: Mutex<HeadlessLog>,
    pub window: window::WindowMemory,
    leaving: Leaving,
    /// When the page's process ended lately (`page_died`).
    #[cfg(target_os = "macos")]
    crashes: Mutex<Vec<std::time::Instant>>,
}

/// A lock that another thread's panic doesn't poison for good.
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn text<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

// ── Calls with bytes: a line of JSON with everything else, then the bytes (bridge.js) ──

fn with_bytes<'a, T: DeserializeOwned>(request: &'a Request) -> Result<(T, &'a [u8]), String> {
    let InvokeBody::Raw(body) = request.body() else { return Err("The call has no bytes.".into()) };
    let end = body.iter().position(|b| *b == b'\n').ok_or("The call has no arguments.")?;
    Ok((serde_json::from_slice(&body[..end]).map_err(text)?, &body[end + 1..]))
}

fn answer_with_bytes(head: &impl Serialize, bytes: &[u8]) -> Result<Response, String> {
    let mut body = serde_json::to_vec(head).map_err(text)?;
    body.reserve_exact(bytes.len() + 1);
    body.push(b'\n');
    body.extend_from_slice(bytes);
    Ok(Response::new(body))
}

// ── The memo folder's files: each answer is a `NativeResult` in the page ──

fn result<T: Serialize>(outcome: disk::Result<T>) -> Value {
    match outcome {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(e) => json!({ "ok": false, "code": e.code, "message": e.message }),
    }
}

#[tauri::command(async)]
fn list_files(desktop: State<Desktop>, dir: &str) -> Value {
    result(desktop.folders.store().and_then(|store| store.list(dir)))
}

#[tauri::command(async)]
fn read_file(desktop: State<Desktop>, path: &str) -> Result<Response, String> {
    match desktop.folders.store().and_then(|store| store.read(path)) {
        Ok((bytes, version)) => answer_with_bytes(&json!({ "ok": true, "version": version }), &bytes),
        Err(e) => answer_with_bytes(&result::<()>(Err(e)), &[]),
    }
}

#[tauri::command(async)]
fn write_file(request: Request<'_>, desktop: State<'_, Desktop>) -> Result<Value, String> {
    let ((path, expected, create), bytes): ((String, Option<String>, bool), _) = with_bytes(&request)?;
    let options = WriteOptions { expected: expected.as_deref(), create };
    Ok(result(desktop.folders.store().and_then(|store| store.write(&path, bytes, options))))
}

#[tauri::command(async)]
fn move_file(desktop: State<Desktop>, from: &str, to: &str) -> Value {
    result(desktop.folders.store().and_then(|store| store.rename(from, to)))
}

#[tauri::command(async)]
fn remove_file(desktop: State<Desktop>, path: &str) -> Value {
    result(desktop.folders.store().and_then(|store| store.remove(path)))
}

#[tauri::command(async)]
fn make_dir(desktop: State<Desktop>, path: &str) -> Value {
    result(desktop.folders.store().and_then(|store| store.make_dir(path)))
}

#[tauri::command(async)]
fn remove_dir(desktop: State<Desktop>, path: &str) -> Value {
    result(desktop.folders.store().and_then(|store| store.remove_dir(path)))
}

// ── The memo folder ──

#[tauri::command(async)]
fn current_folder(desktop: State<Desktop>) -> Option<FolderInfo> {
    desktop.folders.current()
}

/// Asks for a folder and opens it; None when the user cancelled.
#[tauri::command(async)]
fn choose_folder(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<Desktop>,
) -> Result<Option<FolderInfo>, String> {
    let picked = if desktop.headless {
        let mut log = lock(&desktop.log);
        log.dialogs.push("Open Memo Folder".into());
        log.choose_folder.clone()
    } else {
        let dialog = app.dialog().file().set_title("Open Memo Folder").set_parent(&window);
        let picked = dialog.set_can_create_directories(true).blocking_pick_folder();
        picked.map(tauri_plugin_dialog::FilePath::into_path).transpose().map_err(text)?
    };
    picked.map(|folder| desktop.folders.open(&folder).map_err(text)).transpose()
}

/// Opens the Voxlet folder in iCloud Drive or Documents, making it (PRD §18).
#[tauri::command(async)]
fn use_default_folder(desktop: State<Desktop>) -> Result<FolderInfo, String> {
    desktop.folders.open(&desktop.default_parent.path.join("Voxlet")).map_err(text)
}

// ── Sync and transcription ──

#[tauri::command(async)]
fn nas_fetch(request: Request<'_>) -> Result<Response, String> {
    let (call, body): (nas::NasRequest, _) = with_bytes(&request)?;
    let (reply, bytes) = nas::fetch(&call, body)?;
    answer_with_bytes(&reply, &bytes)
}

#[tauri::command(async)]
fn transcribe_check(desktop: State<Desktop>, settings: whisper::Settings) -> Option<&'static str> {
    whisper::problem(&settings, &desktop.env)
}

#[tauri::command(async)]
fn transcribe(
    app: AppHandle,
    desktop: State<Desktop>,
    job: &str,
    audio: &str,
    settings: whisper::Settings,
) -> Result<whisper::Transcript, String> {
    let store = desktop.folders.store().map_err(text)?;
    let progress = |percent| tell_page(&app, &format!("progress({}, {percent})", json!(job)));
    desktop.transcriptions.run(job, &store, audio, &settings, &desktop.env, &progress)
}

#[tauri::command]
fn transcribe_cancel(desktop: State<Desktop>, job: &str) {
    desktop.transcriptions.cancel(job);
}

// ── The microphone and the system audio ──

/// Asks macOS for the microphone the first time; true when Voxlet may record (PRD §5.2). A headless run never asks.
#[tauri::command(async)]
fn ask_for_mic(desktop: State<Desktop>) -> bool {
    if desktop.headless {
        let mut log = lock(&desktop.log);
        let allowed = log.allow_microphone;
        log.dialogs
            .push(format!("Microphone: {}", if allowed { "test tone" } else { "refused without asking" }));
        return allowed;
    }
    mic::ask()
}

/// The names of the microphones connected now; None when the page should look itself.
#[tauri::command(async)]
fn mic_names(desktop: State<Desktop>) -> Option<Vec<String>> {
    if desktop.headless { lock(&desktop.log).microphones.clone() } else { mic::names() }
}

#[tauri::command]
fn open_mic_settings(app: AppHandle) {
    open_privacy_settings(&app, mic::PRIVACY_URL);
}

/// Asks macOS for the system audio the first time (PRD §5.5).
#[tauri::command(async)]
fn allow_system_audio(desktop: State<Desktop>) -> bool {
    if desktop.headless {
        let mut log = lock(&desktop.log);
        let allowed = !log.refuse_system_audio;
        log.dialogs.push(format!("System audio: {}", if allowed { "test tone" } else { "refused" }));
        return allowed;
    }
    system_audio::offered(false) && system_audio::ask()
}

#[tauri::command(async)]
fn start_system_audio(desktop: State<Desktop>) -> Result<u32, String> {
    desktop.system_audio.start(desktop.headless)
}

/// The sound since the last call, after a byte that is 0 when the stream has ended.
#[tauri::command(async)]
fn read_system_audio(desktop: State<Desktop>) -> Response {
    let sound = desktop.system_audio.read();
    let mut body = vec![u8::from(sound.is_some())];
    body.extend(sound.unwrap_or_default());
    Response::new(body)
}

#[tauri::command(async)]
fn stop_system_audio(desktop: State<Desktop>) {
    desktop.system_audio.stop();
}

#[tauri::command]
fn open_system_audio_settings(app: AppHandle) {
    open_privacy_settings(&app, system_audio::PRIVACY_URL);
}

fn open_privacy_settings(app: &AppHandle, pane: &str) {
    if cfg!(target_os = "macos") {
        open_outside(app, pane);
    }
}

// ── The menu bar and the window ──

#[tauri::command]
fn set_menu(app: AppHandle, items: Vec<Value>) -> Result<(), String> {
    show_menu(&app, menu::page_items(&items)).map_err(text)
}

fn show_menu(app: &AppHandle, page: Vec<menu::Item>) -> tauri::Result<()> {
    let menus = menu::with_standard_menus(page, cfg!(target_os = "macos"), cfg!(debug_assertions));
    // A bad accelerator, say, leaves the menu bar there is.
    app.set_menu(menu::build(app, &menus)?)?;
    Ok(())
}

#[tauri::command]
fn close_answer(app: AppHandle, desktop: State<Desktop>, answer: Answer) {
    let act = lock(&desktop.leaving.window).answer(answer);
    go_on(&app, act);
}

#[tauri::command]
fn drag_window(window: WebviewWindow, desktop: State<Desktop>) -> Result<(), String> {
    if desktop.headless {
        lock(&desktop.log).title_bar.push("drag".into());
        return Ok(());
    }
    window.start_dragging().map_err(text)
}

#[tauri::command]
fn title_bar_double_click(window: WebviewWindow, desktop: State<Desktop>) -> Result<(), String> {
    if desktop.headless {
        lock(&desktop.log).title_bar.push("double-click".into());
        return Ok(());
    }
    window::title_bar_double_click(&window).map_err(text)
}

/// A menu item was chosen: the app's own, or a command for the page.
pub fn run_menu_item(app: &AppHandle, id: &str) {
    if id == menu::QUIT {
        return quit(app);
    }
    let Some(window) = window::main(app) else { return };
    let desktop = app.state::<Desktop>();
    let done = match id {
        menu::ZOOM_RESET => window::zoom(&window, &desktop.window, |_| 1.0),
        menu::ZOOM_IN => window::zoom(&window, &desktop.window, |z| z * window::zoom_step()),
        menu::ZOOM_OUT => window::zoom(&window, &desktop.window, |z| z / window::zoom_step()),
        menu::FULL_SCREEN => window.is_fullscreen().and_then(|on| window.set_fullscreen(!on)),
        menu::MINIMIZE => window.minimize(),
        menu::MAXIMIZE => window::toggle_maximized(&window),
        #[cfg(debug_assertions)]
        menu::DEV_TOOLS => {
            if window.is_devtools_open() {
                window.close_devtools();
            } else {
                window.open_devtools();
            }
            Ok(())
        }
        id => {
            // The system flips the tick of the item chosen. Only the page knows whether it should be there.
            if let Some(item) = menu::checkbox(app, id) {
                let _ = item.is_checked().and_then(|on| item.set_checked(!on));
            }
            tell_page(app, &format!("command({})", json!(id)));
            Ok(())
        }
    };
    if let Err(e) = done {
        eprintln!("{id} failed: {e}");
    }
}

/// Calls a function of the page's `__voxletHost` (bridge.js), if there is a page.
fn tell_page(app: &AppHandle, call: &str) {
    if let Some(window) = window::main(app)
        && let Err(e) = window.eval(format!("__voxletHost.{call}"))
    {
        eprintln!("The page could not be told {call}: {e}");
    }
}

/// Opens a link from the page in the browser or the mail app; anything else is refused.
fn open_link(app: &AppHandle, url: &tauri::Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        open_outside(app, url.as_str());
    }
}

fn open_outside(app: &AppHandle, url: &str) {
    let desktop = app.state::<Desktop>();
    if desktop.headless {
        lock(&desktop.log).opened.push(url.into());
    } else if let Err(e) = app.opener().open_url(url, None::<&str>) {
        eprintln!("Could not open {url}: {e}");
    }
}

// ── Closing and quitting ──

/// Brings the window to the front, making one if it was closed (macOS keeps running with none).
fn show_window(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if desktop.leaving.ending.load(Ordering::SeqCst) {
        desktop.leaving.reopen.store(true, Ordering::SeqCst);
    } else if let Some(window) = window::main(app) {
        window::show(&window);
    } else if let Err(e) = open_window(app) {
        eprintln!("Could not open a window: {e}");
    }
}

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let window = window::create(app)?;
    let for_events = window.clone();
    window.on_window_event(move |event| on_window_event(&for_events, event));
    Ok(())
}

/// Quits once the page has saved and the window has closed.
pub fn quit(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    desktop.leaving.quitting.store(true, Ordering::SeqCst);
    // Set first, so a window that closes meanwhile quits too.
    if window::main(app).is_some() {
        close(app);
    } else {
        finish(app);
    }
}

/// The same for the system, which waits for an answer (`mac::save_before_terminating`).
#[cfg(target_os = "macos")]
pub fn quit_for_system(app: &AppHandle) {
    app.state::<Desktop>().leaving.system_waits.store(true, Ordering::SeqCst);
    let app = app.clone();
    // The system has to know that it should wait before it gets the answer.
    std::thread::spawn(move || quit(&app));
}

/// Asks the page whether the window may close.
fn close(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if let Some(window) = window::main(app) {
        window::remember(&window, &desktop.window);
    }
    let act = lock(&desktop.leaving.window).close();
    go_on(app, act);
}

/// Does what the close handshake says is next.
fn go_on(app: &AppHandle, act: Act) {
    let desktop = app.state::<Desktop>();
    match act {
        Act::Nothing => {}
        Act::Ask => {
            let question = lock(&desktop.leaving.window).question();
            let late = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(CLOSE_WAIT);
                let act = lock(&late.state::<Desktop>().leaving.window).timed_out(question);
                go_on(&late, act);
            });
            tell_page(app, "closeRequested()");
        }
        Act::CancelQuit => {
            desktop.leaving.quitting.store(false, Ordering::SeqCst);
            #[cfg(target_os = "macos")]
            if desktop.leaving.system_waits.swap(false, Ordering::SeqCst) {
                let _ = app.run_on_main_thread(|| mac::answer_system(false));
            }
        }
        Act::Close => end_window(app),
    }
}

/// Puts the window away. Its last writes need a moment more (`STORAGE_WAIT`), which nobody has to watch.
fn end_window(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if desktop.leaving.ending.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = window::main(app) {
        let _ = window.hide();
    }
    desktop.transcriptions.stop_all();
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STORAGE_WAIT);
        let desktop = app.state::<Desktop>();
        // Elsewhere an app ends with its last window.
        if desktop.leaving.quitting.load(Ordering::SeqCst) || cfg!(not(target_os = "macos")) {
            finish(&app);
        } else if let Some(window) = window::main(&app) {
            let _ = window.destroy();
        }
    });
}

/// The window is gone, and the app goes on without one.
fn on_window_gone(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    desktop.system_audio.stop();
    *lock(&desktop.leaving.window) = CloseHandshake::default();
    desktop.leaving.ending.store(false, Ordering::SeqCst);
    let reopen = desktop.leaving.reopen.swap(false, Ordering::SeqCst);
    // It quits by itself only when the window was still there.
    if desktop.leaving.quitting.load(Ordering::SeqCst) {
        finish(app);
    } else if reopen {
        // Not from within the old window's last event.
        let app = app.clone();
        std::thread::spawn(move || {
            let on_main = app.clone();
            let _ = app.run_on_main_thread(move || show_window(&on_main));
        });
    }
}

/// Ends the app. Everything has been saved.
fn finish(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    desktop.system_audio.stop();
    #[cfg(target_os = "macos")]
    if desktop.leaving.system_waits.load(Ordering::SeqCst) {
        let _ = app.run_on_main_thread(|| mac::answer_system(true));
        return;
    }
    app.exit(0);
}

fn on_window_event(window: &WebviewWindow, event: &WindowEvent) {
    let app = window.app_handle();
    let desktop = app.state::<Desktop>();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close(app);
        }
        WindowEvent::Destroyed => on_window_gone(app),
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            // Full screen hides the traffic lights, so the page drops the room it keeps for them.
            if let Some(on) = window::full_screen_changed(window, &desktop.window) {
                tell_page(app, &format!("fullScreen({on})"));
            }
            window::note(&desktop.window);
        }
        _ => {}
    }
}

/// The page's process ended. On the way out nothing is left to wait for; otherwise the page loads again, unless it keeps
/// ending. What it recorded is in the spool, which it then offers to save.
#[cfg(target_os = "macos")]
fn page_died(webview: &tauri::Webview) {
    let app = webview.app_handle();
    let desktop = app.state::<Desktop>();
    desktop.transcriptions.stop_all();
    desktop.system_audio.stop();
    if desktop.leaving.ending.load(Ordering::SeqCst) {
        return;
    }
    let quitting = desktop.leaving.quitting.load(Ordering::SeqCst);
    match lock(&desktop.leaving.window).page_gone(quitting) {
        Act::Nothing => {}
        act => return go_on(app, act),
    }
    if closing::reload_after_crash(&mut lock(&desktop.crashes), std::time::Instant::now()) {
        window::load_again(webview);
    } else {
        eprintln!("The window keeps crashing.");
    }
}

fn setup(app: &AppHandle, env: Env, headless: bool) -> Result<(), Box<dyn std::error::Error>> {
    let paths = paths::data_paths(&env, headless, &app.path().config_dir()?, || {
        let temp = std::env::temp_dir();
        paths::remove_stale_profiles(&temp, paths::alive);
        paths::headless_profile(&temp)
    });
    std::fs::create_dir_all(&paths.data)?;
    let home = app.path().home_dir()?;
    let documents = || app.path().document_dir().unwrap_or_else(|_| home.join("Documents"));
    let default_parent = paths::default_parent(
        paths.documents.as_deref(),
        cfg!(target_os = "macos"),
        &home,
        documents,
        std::path::Path::is_dir,
    );
    app.manage(Desktop {
        headless,
        env,
        default_parent,
        folders: Folders::start(paths.data.join("folder.json"), paths.folder.as_deref())?,
        transcriptions: whisper::Transcriptions::default(),
        system_audio: system_audio::SystemAudio::default(),
        log: Mutex::default(),
        window: window::WindowMemory::load(&paths.data, !headless),
        paths,
        leaving: Leaving::default(),
        #[cfg(target_os = "macos")]
        crashes: Mutex::default(),
    });
    #[cfg(target_os = "macos")]
    {
        mac::spell_as_a_browser_does();
        mac::save_before_terminating(app);
    }
    // Sleep stops a recording and saves what was captured (PRD §5.4).
    let sleeper = app.clone();
    sleep::watch(move || tell_page(&sleeper, "suspend()"));
    show_menu(app, Vec::new())?;
    open_window(app)?;
    Ok(())
}

fn on_run_event(app: &AppHandle, event: &RunEvent) {
    match event {
        // `code` is None when the last window closed, which quits nothing by itself: `finish` does.
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_window(app),
        RunEvent::Exit => {
            let desktop = app.state::<Desktop>();
            desktop.transcriptions.stop_all();
            if desktop.paths.temporary {
                let _ = std::fs::remove_dir_all(&desktop.paths.data);
            }
        }
        _ => {}
    }
}

/// A headless run that hits a bug says so on stderr and exits with code 1, on whatever thread it happens, so the check
/// fails. Aborting instead would make the system show its crash report.
fn exit_on_panic() {
    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        print(panic);
        std::process::exit(1);
    }));
}

fn main() {
    let env = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .collect::<Env>();
    let args = std::env::args_os().filter_map(|a| a.into_string().ok()).collect::<Vec<_>>();
    let headless = paths::is_headless(&args, &env);
    if headless {
        exit_on_panic();
    }

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Its own click handler would take every link and call a command the page may not: `open_link` opens them.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        // The app builds its own menu bar; until the page sends its part, it has only the standard one.
        .enable_macos_default_menu(false);
    // A check never meets the owner's running copy.
    if !headless && paths::named(&env, "VOXLET_USER_DATA").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)));
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.on_web_content_process_terminate(page_died);
    }
    builder
        .invoke_handler(tauri::generate_handler![
            list_files,
            read_file,
            write_file,
            move_file,
            remove_file,
            make_dir,
            remove_dir,
            current_folder,
            choose_folder,
            use_default_folder,
            nas_fetch,
            transcribe_check,
            transcribe,
            transcribe_cancel,
            ask_for_mic,
            mic_names,
            open_mic_settings,
            allow_system_audio,
            start_system_audio,
            read_system_audio,
            stop_system_audio,
            open_system_audio_settings,
            set_menu,
            close_answer,
            drag_window,
            title_bar_double_click,
        ])
        .on_menu_event(|app, event| run_menu_item(app, event.id().as_ref()))
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            if headless {
                app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
            }
            setup(app.handle(), env, headless)
        })
        .build(tauri::generate_context!())
        .expect("Voxlet could not start")
        .run(|app, event| on_run_event(app, &event));
}
