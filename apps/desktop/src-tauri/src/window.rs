//! The app's one window: making it, where it goes, and its zoom (PRD §12).

use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{Color, NewWindowResponse, PageLoadEvent, PermissionResponse};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::window_state::{Rect, SavedWindow, parse_saved_window, place_window};
use crate::{Desktop, disk, electron_import, lock, mic, open_link};

const LABEL: &str = "main";
/// Where the traffic lights go: their centre on the middle of the page's top row (`e2e/desktop.spec.ts` measures it).
#[cfg(target_os = "macos")]
const LIGHTS: (f64, f64) = (18.0, 28.0);
const DEFAULT_SIZE: (f64, f64) = (1100.0, 760.0);
const MIN_SIZE: (f64, f64) = (640.0, 440.0);
/// How far Zoom In and Zoom Out go.
const ZOOM_RANGE: (f64, f64) = (0.25, 5.0);
/// How long the window has to stay put before its place is saved.
const SETTLE: Duration = Duration::from_millis(500);

/// One step of Zoom In and Zoom Out: two make 120%.
pub fn zoom_step() -> f64 {
    1.2_f64.sqrt()
}

/// Where the window is, kept in `window-state.json`.
pub struct WindowMemory {
    file: PathBuf,
    /// The place last known, with the size it has when not maximized.
    last: Mutex<Option<SavedWindow>>,
    zoom: Mutex<f64>,
    full_screen: AtomicBool,
    /// This window has been on the screen.
    shown: AtomicBool,
    /// Wakes the thread that saves once the window settles.
    moved: Mutex<Option<Sender<()>>>,
    keep: bool,
}

impl WindowMemory {
    /// Without `keep` (a headless run) the window opens at the default size and nothing is remembered.
    pub fn load(data: &Path, keep: bool) -> Self {
        let file = data.join("window-state.json");
        let last = disk::read_json(&file).filter(|_| keep).and_then(parse_saved_window);
        let saved = last.and_then(|w| w.zoom).or_else(|| electron_import::old_zoom(data).filter(|_| keep));
        let zoom = saved.unwrap_or(1.0).clamp(ZOOM_RANGE.0, ZOOM_RANGE.1);
        Self {
            file,
            last: Mutex::new(last),
            zoom: Mutex::new(zoom),
            full_screen: AtomicBool::new(false),
            shown: AtomicBool::new(false),
            moved: Mutex::default(),
            keep,
        }
    }
}

pub fn main(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

fn work_area(monitor: &Monitor) -> Rect {
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let position = area.position.to_logical::<f64>(scale);
    let size = area.size.to_logical::<f64>(scale);
    Rect { x: position.x, y: position.y, width: size.width, height: size.height }
}

/// The window's outer bounds, in logical pixels.
pub fn bounds(window: &WebviewWindow) -> tauri::Result<Rect> {
    let scale = window.scale_factor()?;
    let position = window.outer_position()?.to_logical::<f64>(scale);
    let size = window.outer_size()?.to_logical::<f64>(scale);
    Ok(Rect { x: position.x, y: position.y, width: size.width, height: size.height })
}

/// The window's outer size less its content's.
fn frame(window: &WebviewWindow) -> tauri::Result<LogicalSize<f64>> {
    let scale = window.scale_factor()?;
    let (outer, inner) = (window.outer_size()?, window.inner_size()?);
    Ok(LogicalSize::new(
        f64::from(outer.width.saturating_sub(inner.width)) / scale,
        f64::from(outer.height.saturating_sub(inner.height)) / scale,
    ))
}

/// How far down the middle of the close button is, for the checks.
#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn lights_middle(window: &WebviewWindow) -> tauri::Result<Option<f64>> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let (sender, middle) = channel();
    let target = window.clone();
    window.run_on_main_thread(move || {
        // SAFETY: Tauri's window is an NSWindow that lives as long as `target`, and this is the main thread.
        let found = target.ns_window().ok().and_then(|pointer| unsafe {
            let native = &*pointer.cast::<NSWindow>();
            let button = native.standardWindowButton(NSWindowButton::CloseButton)?;
            let place = button.convertRect_toView(button.bounds(), None);
            Some(native.frame().size.height - place.origin.y - place.size.height / 2.0)
        });
        let _ = sender.send(found);
    })?;
    Ok(middle.recv().ok().flatten())
}

fn set_bounds(window: &WebviewWindow, to: Rect) -> tauri::Result<()> {
    let frame = frame(window)?;
    window.set_size(LogicalSize::new(to.width - frame.width, to.height - frame.height))?;
    window.set_position(LogicalPosition::new(to.x, to.y))
}

/// Where the window opens: where it was, or at the top left of the screen the pointer is on.
fn opening_place(app: &AppHandle, saved: Option<Rect>) -> tauri::Result<Rect> {
    let pointer = app.cursor_position().ok().and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    let screen = match pointer {
        Some(monitor) => Some(monitor),
        None => app.primary_monitor()?,
    };
    let area =
        screen.map_or(Rect { x: 0.0, y: 0.0, width: 1280.0, height: 800.0 }, |monitor| work_area(&monitor));
    let fallback =
        Rect { width: DEFAULT_SIZE.0.min(area.width), height: DEFAULT_SIZE.1.min(area.height), ..area };
    let areas: Vec<Rect> = app.available_monitors()?.iter().map(work_area).collect();
    Ok(place_window(saved, &areas, fallback, MIN_SIZE))
}

/// The page's own address: `tauri://localhost` on macOS and Linux, `http://tauri.localhost` on Windows.
fn page_url() -> tauri::Url {
    let address =
        if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    address.parse().expect("a fixed address")
}

/// Only the app's own page may be in the window, reach the app or use the microphone.
fn is_own_page(url: &tauri::Url) -> bool {
    let own = page_url();
    url.scheme() == own.scheme() && url.host() == own.host() && url.port() == own.port()
}

/// Makes the window. It stays hidden until the page has loaded, so nobody sees it empty.
pub fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let desktop = app.state::<Desktop>();
    let headless = desktop.headless;
    let saved = *lock(&desktop.window.last);
    desktop.window.shown.store(false, Ordering::SeqCst);
    let place = opening_place(app, saved.map(|w| w.rect()))?;
    // On macOS the window has no title bar: the page's toolbar holds the traffic lights (the page's `vx-unified`
    // rules). Other systems keep their own frame.
    let chrome = if cfg!(target_os = "macos") { "unified" } else { "native" };
    let host = json!({
        "version": app.package_info().version.to_string(),
        "chrome": chrome,
        "defaultParent": desktop.default_parent.label,
        "systemAudio": crate::system_audio::offered(headless),
        "systemAudioStream": crate::system_audio::streams(headless),
        "imported": electron_import::old_storage(&desktop.paths.data),
    });
    let links = app.clone();
    let page = WebviewUrl::App("index.html".into());

    let mut builder = WebviewWindowBuilder::new(app, LABEL, page)
        .title("Voxlet")
        .position(place.x, place.y)
        .inner_size(place.width, place.height)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .visible(false)
        .initialization_script(include_str!("bridge.js").replace("__HOST__", &host.to_string()))
        // A recording goes on while the window is hidden (`mac::keep_awake` does the rest on macOS).
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // Only our page may use the microphone, and nothing may use the camera (PRD §5.2).
        .on_permission_request(move |webview, kind| {
            let own = webview.url().is_ok_and(|url| is_own_page(&url));
            if mic::allowed(&kind, own, headless) {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        })
        // Memos are dragged within the page, onto a folder.
        .disable_drag_drop_handler()
        // Every page in the window is the app's own.
        .on_navigation(is_own_page)
        .on_new_window(move |url, _| {
            open_link(&links, &url);
            NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
            #[cfg(target_os = "macos")]
            let _ = crate::mac::place_lights(&window, LIGHTS);
        })
        .on_page_load(move |window, load| {
            if load.event() == PageLoadEvent::Finished {
                on_loaded(&window, load.url(), saved.is_some_and(|w| w.maximized));
            }
        });
    if headless {
        builder = builder
            .focused(false)
            .initialization_script(include_str!("../../../../e2e/quiet.js"))
            .initialization_script(include_str!("headless.js"));
    }
    if desktop.paths.moved {
        builder = check_storage(builder, &desktop.paths);
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(LIGHTS.0, LIGHTS.1))
            .accept_first_mouse(false);
    }
    let window = builder.build()?;
    // The page's window grey (`--vx-window`), so a slow first paint doesn't flash.
    let dark = window.theme()? == tauri::Theme::Dark;
    let background = if dark { Color(0x23, 0x23, 0x25, 0xff) } else { Color(0xf3, 0xf3, 0xf4, 0xff) };
    window.set_background_color(Some(background))?;
    // Saved sizes include the frame, which the builder adds on Windows and Linux.
    if cfg!(not(target_os = "macos")) {
        set_bounds(&window, place)?;
    }
    let zoom = *lock(&desktop.window.zoom);
    if zoom != 1.0 {
        window.set_zoom(zoom)?;
    }
    save_when_settled(&window, &desktop.window);
    Ok(window)
}

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

/// The page's storage for a check's own profile, apart from the owner's: named for the profile's folder, or gone when
/// the run ends if the run made its own.
#[cfg(target_os = "macos")]
fn check_storage<'a>(builder: Builder<'a>, paths: &crate::paths::DataPaths) -> Builder<'a> {
    use sha2::{Digest, Sha256};
    if paths.temporary {
        return builder.incognito(true);
    }
    let hash = Sha256::digest(paths.data.to_string_lossy().as_bytes());
    builder.profile_identifier(std::array::from_fn(|i| hash[i]))
}

#[cfg(not(target_os = "macos"))]
fn check_storage<'a>(builder: Builder<'a>, paths: &crate::paths::DataPaths) -> Builder<'a> {
    builder.data_directory(paths.data.join("WebView"))
}

/// The page has loaded, and has any old settings with it.
fn on_loaded(window: &WebviewWindow, url: &tauri::Url, maximized: bool) {
    if !is_own_page(url) {
        return;
    }
    let desktop = window.state::<Desktop>();
    electron_import::finish(&desktop.paths.data);
    #[cfg(debug_assertions)]
    if desktop.headless {
        crate::checks::listen(window.app_handle());
    }
    #[cfg(target_os = "macos")]
    {
        if desktop.headless
            && let Err(e) = crate::mac::mute(window)
        {
            eprintln!("The page could not be muted: {e}");
        }
        if let Err(e) = crate::mac::keep_awake(window) {
            eprintln!("The page may run late while it is hidden: {e}");
        }
    }
    // A page that loads again after its process ended leaves the window as it is.
    if desktop.window.shown.swap(true, Ordering::SeqCst) {
        return;
    }
    if maximized && !desktop.headless {
        let _ = window.maximize();
    }
    show(window);
}

/// Brings the window to the front. A headless run only notes it.
pub fn show(window: &WebviewWindow) {
    let desktop = window.state::<Desktop>();
    if desktop.headless {
        lock(&desktop.log).shows += 1;
        return;
    }
    if let Err(e) = window.unminimize().and_then(|()| window.show()).and_then(|()| window.set_focus()) {
        eprintln!("Could not show the window: {e}");
    }
}

/// Notes where the window is now. Maximized, minimized and full screen keep the size it goes back to.
fn look(window: &WebviewWindow, memory: &WindowMemory) -> tauri::Result<()> {
    if window.is_minimized()? || window.is_fullscreen()? {
        return Ok(());
    }
    let (now, maximized, zoom) = (bounds(window)?, window.is_maximized()?, Some(*lock(&memory.zoom)));
    let mut last = lock(&memory.last);
    let Rect { x, y, width, height } = match *last {
        Some(before) if maximized => before.rect(),
        _ => now,
    };
    *last = Some(SavedWindow { x, y, width, height, maximized, zoom });
    Ok(())
}

/// Saves where the window is, before returning.
pub fn remember(window: &WebviewWindow, memory: &WindowMemory) {
    if !memory.keep {
        return;
    }
    let saved = look(window, memory).map_err(|e| e.to_string()).and_then(|()| {
        let last = *lock(&memory.last);
        last.map_or(Ok(()), |w| disk::write_json(&memory.file, &w).map_err(|e| e.to_string()))
    });
    if let Err(e) = saved {
        eprintln!("Could not remember the window position: {e}");
    }
}

/// The window moved or changed size: its place is saved once it stays put.
pub fn note(memory: &WindowMemory) {
    if let Some(moved) = &*lock(&memory.moved) {
        let _ = moved.send(());
    }
}

fn save_when_settled(window: &WebviewWindow, memory: &WindowMemory) {
    if !memory.keep {
        return;
    }
    let (sender, moved) = channel();
    *lock(&memory.moved) = Some(sender);
    let app = window.app_handle().clone();
    std::thread::spawn(move || {
        while moved.recv().is_ok() {
            loop {
                match moved.recv_timeout(SETTLE) {
                    Ok(()) => {}
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            if let Some(window) = main(&app) {
                remember(&window, &app.state::<Desktop>().window);
            }
        }
    });
}

/// Whether the window just went in or out of full screen, and which.
pub fn full_screen_changed(window: &WebviewWindow, memory: &WindowMemory) -> Option<bool> {
    let now = window.is_fullscreen().ok()?;
    (memory.full_screen.swap(now, Ordering::SeqCst) != now).then_some(now)
}

pub fn zoom(window: &WebviewWindow, memory: &WindowMemory, change: impl Fn(f64) -> f64) -> tauri::Result<()> {
    let next = {
        let mut zoom = lock(&memory.zoom);
        *zoom = change(*zoom).clamp(ZOOM_RANGE.0, ZOOM_RANGE.1);
        *zoom
    };
    window.set_zoom(next)?;
    note(memory);
    Ok(())
}

pub fn toggle_maximized(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_maximized()? { window.unmaximize() } else { window.maximize() }
}

/// What the system's own title bar does on a double-click.
pub fn title_bar_double_click(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_fullscreen()? {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    match crate::mac::title_bar_action() {
        crate::mac::TitleBarAction::Minimize => return window.minimize(),
        crate::mac::TitleBarAction::Nothing => return Ok(()),
        crate::mac::TitleBarAction::Zoom => {}
    }
    toggle_maximized(window)
}

/// Loads the page again after its process ended. On a very busy Mac the process may not even start: a plain reload does
/// nothing then, since no page was loaded yet, and the window, which waits for the page, would never show.
#[cfg(target_os = "macos")]
pub fn load_again(webview: &tauri::Webview) {
    let webview = webview.clone();
    std::thread::spawn(move || {
        // Not at once, so a process that keeps ending doesn't keep the Mac busy.
        std::thread::sleep(Duration::from_millis(500));
        if let Err(e) = webview.navigate(page_url()) {
            eprintln!("Could not load the page again: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_zoom_of_the_electron_version_lasts_until_there_is_one_of_its_own() {
        let temp = crate::testing::temp_dir();
        let zoom = |keep| *lock(&WindowMemory::load(temp.path(), keep).zoom);
        assert_eq!(zoom(true), 1.0);
        // What Voxlet 1.1 left after one Zoom In.
        let left = r#"{"partition":{"per_host_zoom_levels":{"5991110770498300441":{"voxlet":0.5}}},"spellcheck":{"dictionaries":["en-US"]}}"#;
        temp.file("Preferences", left);
        assert!((zoom(true) - zoom_step()).abs() < 1e-9);
        assert_eq!(zoom(false), 1.0);
        let own = r#"{"x":1,"y":1,"width":900,"height":700,"zoom":1.0}"#;
        std::fs::write(temp.path().join("window-state.json"), own).unwrap();
        assert_eq!(zoom(true), 1.0);
    }
}
