//! The microphone (PRD §5.2): who may have it, the system's own permission, and the names to choose from.

use tauri::webview::PermissionKind;

/// System Settings › Privacy & Security › Microphone.
pub const PRIVACY_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

/// Whether the web view lets its page have `kind`: only our own page, only the microphone, and never in a headless run,
/// whose page is given a tone instead. The web view asks for a camera with the microphone as `Camera`.
pub fn allowed(kind: &PermissionKind, own_page: bool, headless: bool) -> bool {
    own_page && !headless && matches!(kind, PermissionKind::Microphone)
}

/// Whether a device is one to choose, by its name. The system and this app put some together for their own use.
#[cfg(any(target_os = "macos", test))]
fn choosable(name: &str) -> bool {
    !["CADefaultDeviceAggregate", "VPAUAggregateAudioDevice", crate::system_audio::DEVICE_NAME]
        .iter()
        .any(|own| name.starts_with(own))
}

#[cfg(target_os = "macos")]
pub use mac::{ask, names};

/// Other systems ask for nothing here: the web view does, if anything.
#[cfg(not(target_os = "macos"))]
pub fn ask() -> bool {
    true
}

/// The page lists them itself.
#[cfg(not(target_os = "macos"))]
pub fn names() -> Option<Vec<String>> {
    None
}

#[cfg(target_os = "macos")]
mod mac {
    use crate::core_audio as ca;
    use objc2::runtime::Bool;
    use objc2::{class, msg_send};
    use objc2_foundation::{NSString, ns_string};
    use std::sync::mpsc::channel;

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {}

    /// `AVAuthorizationStatus`; the other two are denied and restricted.
    const NOT_DETERMINED: isize = 0;
    const AUTHORIZED: isize = 3;

    /// Asks macOS for the microphone the first time, and waits for the answer; true when Voxlet may record.
    pub fn ask() -> bool {
        // `AVMediaTypeAudio`.
        let audio: &NSString = ns_string!("soun");
        // SAFETY: the selectors and their types are AVCaptureDevice's. The block is copied by the callee and is called
        // once, on a queue of its own.
        unsafe {
            let status: isize = msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: audio];
            if status != NOT_DETERMINED {
                return status == AUTHORIZED;
            }
            let (sender, answer) = channel();
            let answered = block2::RcBlock::new(move |granted: Bool| {
                let _ = sender.send(granted.as_bool());
            });
            let () = msg_send![
                class!(AVCaptureDevice),
                requestAccessForMediaType: audio,
                completionHandler: &*answered
            ];
            answer.recv().unwrap_or(false)
        }
    }

    /// The names of the microphones connected now. WebKit tells its page none until it has recorded once. Listing them
    /// opens none, and asks for nothing.
    pub fn names() -> Option<Vec<String>> {
        let devices = ca::devices().ok()?;
        let names = devices.into_iter().filter(|d| ca::records(*d)).filter_map(ca::name);
        Some(names.filter(|name| super::choosable(name)).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_what_people_connect_and_not_what_programs_put_together() {
        assert!(choosable("MacBook Pro Microphone"));
        assert!(choosable("Aggregate Device"));
        assert!(!choosable("CADefaultDeviceAggregate-1234-0"));
        assert!(!choosable("Voxlet System Audio"));
    }

    #[test]
    fn only_our_page_may_have_the_microphone_and_nothing_the_camera() {
        assert!(allowed(&PermissionKind::Microphone, true, false));
        assert!(!allowed(&PermissionKind::Microphone, false, false));
        assert!(!allowed(&PermissionKind::Microphone, true, true));
        for kind in [PermissionKind::Camera, PermissionKind::Geolocation, PermissionKind::Notifications] {
            assert!(!allowed(&kind, true, false));
        }
    }
}
