//! What only macOS needs, where Tauri has no call for it.

use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyObject, Imp, NSObjectProtocol, Sel};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationTerminateReply as Reply, NSWorkspace, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{NSDictionary, NSNotification, NSNumber, NSString, NSUserDefaults, ns_string};
use std::ptr::NonNull;
use std::sync::OnceLock;
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Quit from the Dock, logging out and shutting down ask the app's delegate. The window library's doesn't answer, which
/// would end the app in the middle of a recording, so this gives it an answer: wait, until the page has saved.
pub fn save_before_terminating(app: &AppHandle) {
    extern "C-unwind" fn should_terminate(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> Reply {
        let Some(app) = APP.get() else { return Reply::TerminateNow };
        crate::quit_for_system(app);
        Reply::TerminateLater
    }
    let Some(main_thread) = MainThreadMarker::new() else { return };
    let shared = NSApplication::sharedApplication(main_thread);
    let Some(delegate) = shared.delegate() else { return };
    let selector = sel!(applicationShouldTerminate:);
    if delegate.respondsToSelector(selector) || APP.set(app.clone()).is_err() {
        return;
    }
    let object: &AnyObject = (*delegate).as_ref();
    // SAFETY: the function has the method's signature, which the type string spells out (an NSUInteger from self, the
    // selector and an object), and it lives as long as the program.
    unsafe {
        let method = std::mem::transmute::<
            extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Reply,
            Imp,
        >(should_terminate);
        let class = std::ptr::from_ref(object.class()).cast_mut();
        class_addMethod(class, selector, method, c"Q@:@".as_ptr());
    }
    // Set again, so the system looks for the method.
    shared.setDelegate(Some(&delegate));
}

/// Lets the quit the system asked for go on, or stops it: a recording couldn't be saved.
pub fn answer_system(quit: bool) {
    if let Some(main_thread) = MainThreadMarker::new() {
        NSApplication::sharedApplication(main_thread).replyToApplicationShouldTerminate(quit);
    }
}

/// Calls `slept` when the Mac is about to sleep.
pub fn before_sleep(slept: impl Fn() + 'static) {
    let told = block2::RcBlock::new(move |_: NonNull<NSNotification>| slept());
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: without a queue the block runs on the thread that posts, which is the main one for this notification.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceWillSleepNotification),
            None,
            None,
            &told,
        )
    };
    // It lasts until the app quits.
    std::mem::forget(observer);
}

/// Tells this app, and no other, that the Mac is about to sleep, for the checks.
#[cfg(debug_assertions)]
pub fn say_sleep() {
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: the notification takes no object.
    unsafe { center.postNotificationName_object(NSWorkspaceWillSleepNotification, None) };
}

/// Quits as the Dock does, for the checks: the run loop calls it, as it does with the system's events. From inside the
/// window library's event handler, where Tauri's own calls run, nothing of the app could go on while the quit waits.
#[cfg(debug_assertions)]
pub fn terminate() {
    if let Some(main_thread) = MainThreadMarker::new() {
        let app = NSApplication::sharedApplication(main_thread);
        // SAFETY: `terminate:` takes an object or nil.
        unsafe {
            let () = msg_send![&*app, performSelector: sel!(terminate:), withObject: None::<&AnyObject>, afterDelay: 0.0];
        }
    }
}

/// Mutes the page of a headless run, on top of `e2e/quiet.js`. WebKit has no public call for it, so this asks first
/// whether it is there.
pub fn mute(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    /// `_WKMediaAudioMuted`.
    const AUDIO: isize = 1;
    window.with_webview(|webview| {
        // SAFETY: Tauri hands over its WKWebView on the main thread. `_setPageMuted:` takes an NSInteger of flags.
        unsafe {
            let view = &*webview.inner().cast::<AnyObject>();
            if msg_send![view, respondsToSelector: sel!(_setPageMuted:)] {
                let _: () = msg_send![view, _setPageMuted: AUDIO];
            }
        }
    })
}

/// Text fields underline misspelled words and change nothing by themselves, as in a browser. The web view would
/// otherwise follow the system's keyboard settings: no underlines, but straight quotes and words changed while typing.
/// These are defaults for this run, so a choice made in the Edit or right-click menu still wins.
pub fn spell_as_a_browser_does() {
    let on = [ns_string!("WebContinuousSpellCheckingEnabled")];
    let off = [
        ns_string!("WebAutomaticSpellingCorrectionEnabled"),
        ns_string!("WebAutomaticQuoteSubstitutionEnabled"),
        ns_string!("WebAutomaticDashSubstitutionEnabled"),
        ns_string!("WebAutomaticTextReplacementEnabled"),
    ];
    let names: Vec<&NSString> = on.iter().chain(&off).copied().collect();
    let values: Vec<_> = names.iter().map(|name| NSNumber::new_bool(on.contains(name))).collect();
    let defaults = NSDictionary::from_retained_objects(&names, &values);
    // SAFETY: every value is a number, which a defaults domain may hold.
    unsafe {
        let _: () = msg_send![&*NSUserDefaults::standardUserDefaults(), registerDefaults: &*defaults];
    }
}

/// What a double-click on a title bar does on this Mac (System Settings > Desktop & Dock).
#[derive(Debug, PartialEq)]
pub enum TitleBarAction {
    Zoom,
    Minimize,
    Nothing,
}

pub fn title_bar_action() -> TitleBarAction {
    let action = NSUserDefaults::standardUserDefaults().stringForKey(ns_string!("AppleActionOnDoubleClick"));
    match action.map(|a| a.to_string()).as_deref() {
        Some("Minimize") => TitleBarAction::Minimize,
        Some("None") => TitleBarAction::Nothing,
        _ => TitleBarAction::Zoom,
    }
}

/// Keeps the page at full speed while its window is hidden, minimised or covered, as the Electron versions did: WebKit
/// would run its timers late, and its processes below everything else the computer does, so a recording's chunks would
/// be written late on a busy Mac. WebKit has no public call for either, so this asks first whether they are there;
/// without them it records on, as WebKit leaves a page alone that uses the microphone.
pub fn keep_awake(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    /// The activity of a page in view.
    const FOREGROUND: i32 = 2;
    window.with_webview(|webview| {
        // SAFETY: Tauri hands over its WKWebView on the main thread. Each setter takes the type passed here.
        unsafe {
            let view = &*webview.inner().cast::<objc2_web_kit::WKWebView>();
            let settings = view.configuration().preferences();
            if msg_send![&settings, respondsToSelector: sel!(_setHiddenPageDOMTimerThrottlingEnabled:)] {
                let _: () = msg_send![&settings, _setHiddenPageDOMTimerThrottlingEnabled: false];
            }
            if msg_send![&settings, respondsToSelector: sel!(_setAppNapEnabled:)] {
                let _: () = msg_send![&settings, _setAppNapEnabled: false];
            }
            if msg_send![view, respondsToSelector: sel!(_setThrottleStateForTesting:)] {
                let _: () = msg_send![view, _setThrottleStateForTesting: FOREGROUND];
            }
        }
    })
}

/// Puts the traffic lights at `x`, with `y` the height above their lower edge, as Tauri's `traffic_light_position` does
/// when the window opens. AppKit moves them back to its own place whenever the window's title changes.
pub fn place_lights(window: &tauri::WebviewWindow, (x, y): (f64, f64)) -> tauri::Result<()> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let target = window.clone();
    window.run_on_main_thread(move || {
        let Ok(pointer) = target.ns_window() else { return };
        // SAFETY: Tauri's window is an NSWindow that lives as long as `target`, and this is the main thread.
        let native = unsafe { &*pointer.cast::<NSWindow>() };
        // In full screen they are in the menu bar's strip, which AppKit lays out.
        if target.is_fullscreen().unwrap_or(false) {
            return;
        }
        let kinds =
            [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton];
        let buttons: Vec<_> = kinds.iter().filter_map(|kind| native.standardWindowButton(*kind)).collect();
        let [close, minimize, ..] = buttons.as_slice() else { return };
        // SAFETY: the buttons and the bar around them belong to the window above.
        let bar = unsafe { close.superview().and_then(|view| view.superview()) };
        let Some(bar) = bar else { return };
        let mut frame = bar.frame();
        frame.size.height = close.frame().size.height + y;
        frame.origin.y = native.frame().size.height - frame.size.height;
        bar.setFrame(frame);
        let step = minimize.frame().origin.x - close.frame().origin.x;
        let mut left = x;
        for button in &buttons {
            let mut origin = button.frame().origin;
            origin.x = left;
            button.setFrameOrigin(origin);
            left += step;
        }
    })
}
