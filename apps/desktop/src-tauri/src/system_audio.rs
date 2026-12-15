//! Recording what the computer plays (PRD §5.5). WebKit can't capture it, so on a Mac this does, with a Core Audio tap,
//! and the page reads the sound and mixes it into its recording. On Windows the web view captures it itself. A headless
//! run gets a tone, the same way, and never asks the system.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::lock;

/// System Settings › Privacy & Security › Screen & System Audio Recording.
pub const PRIVACY_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/// What the device that hears the system audio is called, which is never one to choose as a microphone.
#[cfg(any(target_os = "macos", test))]
pub const DEVICE_NAME: &str = "Voxlet System Audio";

/// Left and right, always.
const CHANNELS: usize = 2;
/// How much sound a read hands over at most, so one that waited long doesn't stall the page.
const READ_FRAMES: usize = 48_000;
/// How much a page that stopped reading leaves here before the oldest goes: it is gone, or will be soon.
const KEPT_SECONDS: usize = 30;

/// Whether this computer can record system audio: Windows, and macOS 14.2 or later, which has process taps. Linux isn't
/// offered yet. A headless run always offers it, with a test tone.
pub fn offered(headless: bool) -> bool {
    headless || cfg!(windows) || streams(false)
}

/// Whether the sound comes from here (`start` and `read`) rather than from the web view's own capture.
pub fn streams(headless: bool) -> bool {
    headless || available()
}

/// Sound on its way to the page: left, right, left, right… The system may send none while nothing plays; the page's own
/// clock then makes the silence.
struct Pipe {
    rate: u32,
    inner: Mutex<Inner>,
}

struct Inner {
    samples: VecDeque<f32>,
    ended: bool,
}

impl Pipe {
    fn new(rate: u32) -> Arc<Self> {
        let samples = VecDeque::with_capacity(rate as usize * CHANNELS * KEPT_SECONDS);
        let inner = Inner { samples, ended: false };
        Arc::new(Self { rate, inner: Mutex::new(inner) })
    }

    /// Adds frames as they are made. Called from the system's audio thread, so it neither waits nor allocates: the
    /// page's reads hold the lock only to copy.
    fn push(&self, frames: impl Iterator<Item = [f32; CHANNELS]>) {
        let mut inner = lock(&self.inner);
        for frame in frames {
            if inner.samples.len() + CHANNELS > inner.samples.capacity() {
                inner.samples.drain(..CHANNELS);
            }
            inner.samples.extend(frame);
        }
    }

    fn end(&self) {
        lock(&self.inner).ended = true;
    }

    /// What has come since the last read, or None when the stream has ended and nothing is left.
    fn read(&self) -> Option<Vec<f32>> {
        let mut inner = lock(&self.inner);
        let waiting = inner.samples.len();
        if waiting == 0 && inner.ended {
            return None;
        }
        Some(inner.samples.drain(..waiting.min(READ_FRAMES * CHANNELS)).collect())
    }
}

/// Makes the sound until it is dropped.
trait Source: Send {
    /// False when it can't go on: the system took it away.
    fn alive(&self) -> bool {
        true
    }
}

struct Running {
    pipe: Arc<Pipe>,
    source: Box<dyn Source>,
}

/// The one stream there is.
#[derive(Default)]
pub struct SystemAudio(Mutex<Option<Running>>);

impl SystemAudio {
    /// Starts the stream, in place of one before it, and answers its sample rate.
    pub fn start(&self, headless: bool) -> Result<u32, String> {
        self.stop();
        let (pipe, source): (Arc<Pipe>, Box<dyn Source>) =
            if headless { Tone::start() } else { start_capture()? };
        let rate = pipe.rate;
        *lock(&self.0) = Some(Running { pipe, source });
        Ok(rate)
    }

    pub fn stop(&self) {
        // Taken out first: ending the source waits for the audio thread.
        let running = lock(&self.0).take();
        drop(running);
    }

    /// The next sound, as little-endian 32-bit floats, waiting a moment for some. None when the stream has ended.
    pub fn read(&self) -> Option<Vec<u8>> {
        for _ in 0..10 {
            let pipe = {
                let running = lock(&self.0);
                let running = running.as_ref()?;
                if !running.source.alive() {
                    running.pipe.end();
                }
                running.pipe.clone()
            };
            let samples = pipe.read()?;
            if !samples.is_empty() {
                return Some(samples.into_iter().flat_map(f32::to_le_bytes).collect());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Some(Vec::new())
    }
}

/// What a headless run hears: 440 Hz on the left, 660 Hz on the right.
struct Tone(Arc<Pipe>);

impl Tone {
    fn start() -> (Arc<Pipe>, Box<dyn Source>) {
        const RATE: u32 = 48_000;
        let started = Instant::now();
        let pipe = Pipe::new(RATE);
        let (to, mut frame) = (Arc::downgrade(&pipe), 0_u32);
        std::thread::spawn(move || {
            // Until the stream is stopped, which drops the pipe or ends it.
            while let Some(pipe) = to.upgrade().filter(|pipe| !lock(&pipe.inner).ended) {
                let due = started.elapsed().as_secs_f64() * f64::from(RATE);
                let wave = |hertz: f64, n: u32| {
                    #[expect(clippy::cast_possible_truncation, reason = "a sample")]
                    let value = (std::f64::consts::TAU * hertz * f64::from(n) / f64::from(RATE)).sin() as f32;
                    value * 0.4
                };
                let first = frame;
                while f64::from(frame) < due {
                    frame += 1;
                }
                pipe.push((first..frame).map(|n| [wave(440.0, n), wave(660.0, n)]));
                drop(pipe);
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        (pipe.clone(), Box::new(Self(pipe)))
    }
}

impl Source for Tone {}

impl Drop for Tone {
    fn drop(&mut self) {
        self.0.end();
    }
}

#[cfg(target_os = "macos")]
fn start_capture() -> Result<(Arc<Pipe>, Box<dyn Source>), String> {
    let (pipe, tap) = mac::Tap::start()?;
    Ok((pipe, Box::new(tap)))
}

#[cfg(not(target_os = "macos"))]
fn start_capture() -> Result<(Arc<Pipe>, Box<dyn Source>), String> {
    Err("System audio can’t be recorded here.".into())
}

#[cfg(target_os = "macos")]
use mac::available;

#[cfg(not(target_os = "macos"))]
fn available() -> bool {
    false
}

/// Asks macOS for the system audio the first time, and waits for the answer; true when Voxlet may record it.
#[cfg(target_os = "macos")]
pub use mac::ask;

#[cfg(not(target_os = "macos"))]
pub fn ask() -> bool {
    true
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Arc, CHANNELS, DEVICE_NAME, Pipe, Source};
    use crate::core_audio::{self as ca, check};
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{ClassType, msg_send};
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSUUID, ns_string};
    use std::ffi::{CStr, c_void};
    use std::ptr::NonNull;
    use std::sync::mpsc::channel;

    type CreateTap = unsafe extern "C-unwind" fn(*mut AnyObject, *mut ca::ObjectId) -> ca::Status;
    type DestroyTap = unsafe extern "C-unwind" fn(ca::ObjectId) -> ca::Status;

    /// A function older systems don't have, so the app can't name it outright: it would not start there.
    fn function(name: &CStr) -> Option<NonNull<c_void>> {
        // SAFETY: `name` ends with a zero byte. Core Audio is loaded, as the app links it.
        NonNull::new(unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) })
    }

    fn create_tap() -> Option<CreateTap> {
        // SAFETY: this is the function's type in CoreAudio/AudioHardwareTapping.h.
        function(c"AudioHardwareCreateProcessTap")
            .map(|f| unsafe { std::mem::transmute::<NonNull<c_void>, CreateTap>(f) })
    }

    fn destroy_tap() -> Option<DestroyTap> {
        // SAFETY: as above.
        function(c"AudioHardwareDestroyProcessTap")
            .map(|f| unsafe { std::mem::transmute::<NonNull<c_void>, DestroyTap>(f) })
    }

    /// Process taps came with macOS 14.2.
    pub fn available() -> bool {
        create_tap().is_some() && destroy_tap().is_some() && AnyClass::get(c"CATapDescription").is_some()
    }

    /// Asks for the system audio. Core Audio has no call for it: it asks by itself when a tap is made, and one made
    /// without permission hears only silence, so the recording would be empty and nobody told. The system's own privacy
    /// calls say it; where they are missing, Core Audio does the asking.
    pub fn ask() -> bool {
        type Preflight = unsafe extern "C-unwind" fn(*const NSString, *const c_void) -> i32;
        type Request =
            unsafe extern "C-unwind" fn(*const NSString, *const c_void, &block2::Block<dyn Fn(Bool)>);
        const GRANTED: i32 = 0;
        const DENIED: i32 = 1;
        let service = ns_string!("kTCCServiceAudioCapture");
        // SAFETY: the path and the names end with a zero byte, the types are those of the framework's functions, and
        // the block is copied by the callee and called once.
        unsafe {
            let framework = libc::dlopen(
                c"/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC".as_ptr(),
                libc::RTLD_LAZY,
            );
            if framework.is_null() {
                return true;
            }
            let find = |name: &CStr| NonNull::new(libc::dlsym(framework, name.as_ptr()));
            let (Some(preflight), Some(request)) = (find(c"TCCAccessPreflight"), find(c"TCCAccessRequest"))
            else {
                return true;
            };
            let preflight = std::mem::transmute::<NonNull<c_void>, Preflight>(preflight);
            let request = std::mem::transmute::<NonNull<c_void>, Request>(request);
            match preflight(service, std::ptr::null()) {
                GRANTED => true,
                DENIED => false,
                _ => {
                    let (sender, answer) = channel();
                    let answered = block2::RcBlock::new(move |granted: Bool| {
                        let _ = sender.send(granted.as_bool());
                    });
                    request(service, std::ptr::null(), &answered);
                    answer.recv().unwrap_or(false)
                }
            }
        }
    }

    /// Everything the Mac plays, as it plays it. Each part is undone when this is dropped, whatever came of the rest.
    #[derive(Default)]
    pub struct Tap {
        tap: ca::ObjectId,
        /// The device that reads the tap: private to this app, with no microphone and no speakers in it.
        device: ca::ObjectId,
        proc: Option<NonNull<c_void>>,
        /// What the audio thread writes to, kept until it has stopped.
        pipe: Option<Arc<Pipe>>,
    }

    // SAFETY: Core Audio's objects may be used and destroyed on any thread.
    unsafe impl Send for Tap {}

    fn tap_description() -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"CATapDescription")?;
        let nobody = NSArray::<NSNumber>::new();
        // SAFETY: the selectors and their types are CATapDescription's; every process but none is everything.
        unsafe {
            let new: Allocated<AnyObject> = msg_send![class, alloc];
            let description: Option<Retained<AnyObject>> =
                msg_send![new, initStereoGlobalTapButExcludeProcesses: &*nobody];
            let description = description?;
            let () = msg_send![&*description, setPrivate: true];
            let () = msg_send![&*description, setName: ns_string!("Voxlet")];
            Some(description)
        }
    }

    /// `AudioHardwareCreateAggregateDevice`'s description of a device that is only the tap.
    fn device_description(tap: &NSString) -> Retained<NSDictionary<NSString, AnyObject>> {
        let yes = NSNumber::new_bool(true);
        let no = NSNumber::new_bool(false);
        let taps = NSDictionary::<NSString, AnyObject>::from_slices(
            &[ns_string!("uid"), ns_string!("drift")],
            &[tap.as_super().as_super(), AsRef::<AnyObject>::as_ref(&*yes)],
        );
        let taps = NSArray::from_retained_slice(&[taps]);
        let uid = NSUUID::UUID().UUIDString();
        NSDictionary::from_slices(
            &[
                ns_string!("uid"),
                ns_string!("name"),
                ns_string!("private"),
                ns_string!("stacked"),
                ns_string!("tapautostart"),
                ns_string!("taps"),
            ],
            &[
                uid.as_ref(),
                NSString::from_str(DEVICE_NAME).as_ref(),
                yes.as_ref(),
                no.as_ref(),
                yes.as_ref(),
                taps.as_ref(),
            ],
        )
    }

    impl Tap {
        pub fn start() -> Result<(Arc<Pipe>, Self), String> {
            let (create, description) =
                create_tap().zip(tap_description()).ok_or("This version of macOS can’t do it")?;
            let mut made = Self::default();
            // SAFETY: the description is a CATapDescription, and its UUID an NSUUID.
            let uid: Retained<NSUUID> = unsafe {
                check("The tap", create(Retained::as_ptr(&description).cast_mut(), &raw mut made.tap))?;
                msg_send![&*description, UUID]
            };
            let format = ca::tap_format(made.tap)?;
            #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a sample rate")]
            let rate = format.sample_rate as u32;
            if rate == 0 || format.bits != 32 {
                return Err(format!("The tap has an unknown format ({format:?})"));
            }
            let device = device_description(&uid.UUIDString());
            let pipe = Pipe::new(rate);
            made.pipe = Some(pipe.clone());
            // SAFETY: an NSDictionary is a CFDictionary. `heard` is given the pipe, which `made` keeps until the device
            // has stopped.
            unsafe {
                let description = Retained::as_ptr(&device).cast();
                check(
                    "The audio device",
                    ca::AudioHardwareCreateAggregateDevice(description, &raw mut made.device),
                )?;
                let to = Arc::as_ptr(&pipe).cast_mut().cast();
                check(
                    "The recording",
                    ca::AudioDeviceCreateIOProcID(made.device, heard, to, &raw mut made.proc),
                )?;
                let proc = made.proc.ok_or("The recording didn’t start")?;
                check("The recording", ca::AudioDeviceStart(made.device, proc))?;
            }
            Ok((pipe, made))
        }
    }

    impl Source for Tap {
        fn alive(&self) -> bool {
            ca::alive(self.device)
        }
    }

    impl Drop for Tap {
        fn drop(&mut self) {
            // SAFETY: each was made above and is undone once, the last made first. Stopping the device waits for `heard`
            // to return, so the pipe may go after it.
            unsafe {
                if let Some(proc) = self.proc.take() {
                    ca::AudioDeviceStop(self.device, proc);
                    ca::AudioDeviceDestroyIOProcID(self.device, proc);
                }
                if self.device != 0 {
                    ca::AudioHardwareDestroyAggregateDevice(self.device);
                }
                if let Some(destroy) = destroy_tap().filter(|_| self.tap != 0) {
                    destroy(self.tap);
                }
            }
            if let Some(pipe) = self.pipe.take() {
                pipe.end();
            }
        }
    }

    /// The system calls this on its audio thread with each piece of sound.
    extern "C-unwind" fn heard(
        _device: ca::ObjectId,
        _now: *const c_void,
        input: *const ca::BufferList,
        _input_time: *const c_void,
        _output: *mut ca::BufferList,
        _output_time: *const c_void,
        pipe: *mut c_void,
    ) -> ca::Status {
        // SAFETY: the list and its samples are valid during this call, and `pipe` is the one `Tap` keeps.
        unsafe {
            let (Some(list), Some(pipe)) = (input.as_ref(), pipe.cast::<Pipe>().as_ref()) else { return 0 };
            let buffers = std::slice::from_raw_parts(list.first.as_ptr(), list.count as usize);
            super::push_buffers(pipe, buffers);
        }
        0
    }

    /// The samples of one buffer, and how many channels are in it.
    pub unsafe fn samples(buffer: &ca::Buffer) -> (&[f32], usize) {
        if buffer.data.is_null() {
            return (&[], CHANNELS);
        }
        // SAFETY: the caller vouches for the buffer, whose size is in bytes.
        let all = unsafe {
            std::slice::from_raw_parts(buffer.data.cast::<f32>(), buffer.size as usize / size_of::<f32>())
        };
        (all, buffer.channels.max(1) as usize)
    }
}

/// Both layouts Core Audio has: left and right in turn in one buffer, or each in its own.
#[cfg(target_os = "macos")]
unsafe fn push_buffers(pipe: &Pipe, buffers: &[crate::core_audio::Buffer]) {
    // SAFETY: the caller vouches for the buffers.
    let mut parts = buffers.iter().map(|buffer| unsafe { mac::samples(buffer) });
    match (parts.next(), parts.next()) {
        (Some((left, 1)), Some((right, 1))) => pipe.push(left.iter().zip(right).map(|(l, r)| [*l, *r])),
        (Some((all, channels)), _) => {
            pipe.push(all.chunks_exact(channels).map(|frame| [frame[0], *frame.get(1).unwrap_or(&frame[0])]));
        }
        (None, _) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hands_over_every_frame_once_in_order() {
        let pipe = Pipe::new(1000);
        pipe.push([[0.1, 0.2], [0.3, 0.4]].into_iter());
        assert_eq!(pipe.read(), Some(vec![0.1, 0.2, 0.3, 0.4]));
        assert_eq!(pipe.read(), Some(vec![]));
        pipe.push([[0.5, 0.6]].into_iter());
        pipe.end();
        assert_eq!(pipe.read(), Some(vec![0.5, 0.6]));
        assert_eq!(pipe.read(), None);
    }

    #[test]
    fn a_page_that_never_reads_leaves_only_the_last_of_it() {
        let pipe = Pipe::new(100);
        let kept = lock(&pipe.inner).samples.capacity();
        pipe.push(std::iter::repeat_n([0.25, 0.25], kept));
        pipe.push([[0.5, 0.75]].into_iter());
        assert_eq!(lock(&pipe.inner).samples.capacity(), kept);
        assert_eq!(lock(&pipe.inner).samples.back(), Some(&0.75));
    }

    #[test]
    fn a_headless_run_hears_a_tone_until_it_stops() {
        let audio = SystemAudio::default();
        assert_eq!(audio.read(), None);
        assert_eq!(audio.start(true), Ok(48_000));
        let mut bytes = 0;
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(500) {
            bytes += audio.read().unwrap().len();
        }
        let seconds = f64::from(u32::try_from(bytes).unwrap()) / 8.0 / 48_000.0;
        assert!((0.4..0.8).contains(&seconds), "{seconds}");
        audio.stop();
        assert_eq!(audio.read(), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_both_of_core_audios_layouts() {
        use crate::core_audio::Buffer;
        let buffer = |channels, samples: &[f32]| Buffer {
            channels,
            size: u32::try_from(size_of_val(samples)).unwrap(),
            data: samples.as_ptr().cast(),
        };
        let pipe = Pipe::new(1000);
        let read = |buffers: &[Buffer]| {
            // SAFETY: the samples outlive the call.
            unsafe { push_buffers(&pipe, buffers) };
            lock(&pipe.inner).samples.drain(..).collect::<Vec<_>>()
        };
        let (both, left, right) = ([1.0, 2.0, 3.0, 4.0], [1.0, 3.0], [2.0, 4.0]);
        assert_eq!(read(&[buffer(2, &both)]), both);
        assert_eq!(read(&[buffer(1, &left), buffer(1, &right)]), both);
        assert_eq!(read(&[buffer(1, &left)]), [1.0, 1.0, 3.0, 3.0]);
        assert!(read(&[]).is_empty());
    }
}
