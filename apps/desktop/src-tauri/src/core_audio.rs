//! The parts of Core Audio the app uses: the names of the microphones, and what the Mac plays.

use objc2::runtime::AnyObject;
use objc2_foundation::NSString;
use std::ffi::c_void;
use std::ptr::{NonNull, null};

pub type ObjectId = u32;
pub type Status = i32;

/// `AudioObjectPropertyAddress`: three four-letter codes.
#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}

/// `AudioStreamBasicDescription`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Format {
    pub sample_rate: f64,
    pub format: u32,
    pub flags: u32,
    pub bytes_per_packet: u32,
    pub frames_per_packet: u32,
    pub bytes_per_frame: u32,
    pub channels: u32,
    pub bits: u32,
    reserved: u32,
}

/// `AudioBuffer`.
#[repr(C)]
pub struct Buffer {
    pub channels: u32,
    /// In bytes.
    pub size: u32,
    pub data: *const c_void,
}

/// `AudioBufferList`: `count` buffers follow the first.
#[repr(C)]
pub struct BufferList {
    pub count: u32,
    pub first: [Buffer; 1],
}

/// `AudioDeviceIOProc`. The times are `AudioTimeStamp`s, which nothing here reads.
pub type IoProc = extern "C-unwind" fn(
    device: ObjectId,
    now: *const c_void,
    input: *const BufferList,
    input_time: *const c_void,
    output: *mut BufferList,
    output_time: *const c_void,
    data: *mut c_void,
) -> Status;

#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C-unwind" {
    fn AudioObjectGetPropertyDataSize(
        object: ObjectId,
        address: *const Address,
        qualifier_size: u32,
        qualifier: *const c_void,
        size: *mut u32,
    ) -> Status;
    fn AudioObjectGetPropertyData(
        object: ObjectId,
        address: *const Address,
        qualifier_size: u32,
        qualifier: *const c_void,
        size: *mut u32,
        data: *mut c_void,
    ) -> Status;
    /// `description` is a `CATapDescription`.
    pub fn AudioHardwareCreateProcessTap(description: *mut AnyObject, tap: *mut ObjectId) -> Status;
    pub fn AudioHardwareDestroyProcessTap(tap: ObjectId) -> Status;
    pub fn AudioHardwareCreateAggregateDevice(description: *const c_void, device: *mut ObjectId) -> Status;
    pub fn AudioHardwareDestroyAggregateDevice(device: ObjectId) -> Status;
    pub fn AudioDeviceCreateIOProcID(
        device: ObjectId,
        proc: IoProc,
        data: *mut c_void,
        id: *mut Option<NonNull<c_void>>,
    ) -> Status;
    pub fn AudioDeviceDestroyIOProcID(device: ObjectId, id: NonNull<c_void>) -> Status;
    pub fn AudioDeviceStart(device: ObjectId, id: NonNull<c_void>) -> Status;
    pub fn AudioDeviceStop(device: ObjectId, id: NonNull<c_void>) -> Status;
}

pub const fn code(letters: [u8; 4]) -> u32 {
    u32::from_be_bytes(letters)
}

const SYSTEM: ObjectId = 1;
const GLOBAL: u32 = code(*b"glob");
const INPUT: u32 = code(*b"inpt");

/// An error when Core Audio says no. Its codes are four letters, mostly.
pub fn check(what: &str, status: Status) -> Result<(), String> {
    if status == 0 {
        return Ok(());
    }
    let letters = status.to_be_bytes();
    let said = if letters.iter().all(u8::is_ascii_graphic) {
        String::from_utf8_lossy(&letters).into_owned()
    } else {
        status.to_string()
    };
    Err(format!("{what} failed ({said})"))
}

fn address(selector: [u8; 4], scope: u32) -> Address {
    Address { selector: code(selector), scope, element: 0 }
}

fn size(object: ObjectId, at: &Address) -> Result<u32, String> {
    let mut size = 0;
    // SAFETY: both pointers are to values that live through the call.
    check("Core Audio", unsafe { AudioObjectGetPropertyDataSize(object, at, 0, null(), &raw mut size) })?;
    Ok(size)
}

/// Reads a property that is one `T`.
///
/// # Safety
/// The property must be a `T`.
pub unsafe fn property<T: Default>(object: ObjectId, selector: [u8; 4]) -> Result<T, String> {
    let at = address(selector, GLOBAL);
    let mut value = T::default();
    let mut size = u32::try_from(size_of::<T>()).map_err(|e| e.to_string())?;
    // SAFETY: `value` has `size` bytes, and the caller vouches for its type.
    let status = unsafe {
        AudioObjectGetPropertyData(object, &raw const at, 0, null(), &raw mut size, (&raw mut value).cast())
    };
    check("Core Audio", status)?;
    Ok(value)
}

/// Every audio device there is.
pub fn devices() -> Result<Vec<ObjectId>, String> {
    let at = address(*b"dev#", GLOBAL);
    let mut size = size(SYSTEM, &at)?;
    let mut devices = vec![0; size as usize / size_of::<ObjectId>()];
    // SAFETY: `devices` has `size` bytes.
    let status = unsafe {
        AudioObjectGetPropertyData(
            SYSTEM,
            &raw const at,
            0,
            null(),
            &raw mut size,
            devices.as_mut_ptr().cast(),
        )
    };
    check("Core Audio", status)?;
    devices.truncate(size as usize / size_of::<ObjectId>());
    Ok(devices)
}

/// Whether a device has sound coming in and isn't hidden.
pub fn records(device: ObjectId) -> bool {
    let inputs = size(device, &address(*b"stm#", INPUT)).unwrap_or(0);
    // SAFETY: the property is a UInt32.
    let hidden: u32 = unsafe { property(device, *b"hidn") }.unwrap_or(0);
    inputs > 0 && hidden == 0
}

pub fn name(device: ObjectId) -> Option<String> {
    text(device, *b"lnam")
}

fn text(object: ObjectId, selector: [u8; 4]) -> Option<String> {
    // SAFETY: the property is a CFString the caller releases, and a CFString is an NSString.
    let text = unsafe {
        let text: Option<NonNull<NSString>> = property(object, selector).ok()?;
        objc2::rc::Retained::from_raw(text?.as_ptr())?
    };
    Some(text.to_string())
}

/// What a tap hears: its format.
pub fn tap_format(tap: ObjectId) -> Result<Format, String> {
    // SAFETY: the property is an AudioStreamBasicDescription.
    unsafe { property(tap, *b"tfmt") }
}

/// Whether a device is still there.
pub fn alive(device: ObjectId) -> bool {
    // SAFETY: the property is a UInt32.
    unsafe { property::<u32>(device, *b"livn") }.is_ok_and(|alive| alive != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_show_core_audios_letters() {
        assert_eq!(check("It", 0), Ok(()));
        let status = i32::from_be_bytes(*b"nope");
        assert_eq!(check("It", status), Err("It failed (nope)".into()));
        assert_eq!(check("It", -50), Err("It failed (-50)".into()));
    }
}
