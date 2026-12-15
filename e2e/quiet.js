// Runs in the page before its own scripts in every automated check outside Chromium, which is muted and has a fake
// microphone by itself. Audio really plays but nothing is heard, and the microphone is a generated tone: the page
// never reaches a real device, so the system never asks about one.
(() => {
  const play = HTMLMediaElement.prototype.play;
  /** Every player used, the latest last. */
  const played = [];
  HTMLMediaElement.prototype.play = function () {
    this.muted = true;
    if (played.at(-1) !== this) played.push(this);
    return play.call(this);
  };

  /** How long the last microphone's tone has sounded, and how long ago it began, in seconds. */
  let made = () => null;

  /** Every microphone opened, for a check to look at or end. */
  const opened = [];
  /**
   * A microphone that plays a tone. Its pitch climbs `SLIDE` Hz a second from 500 Hz, so a check can read from any
   * moment of a recording when it was made.
   */
  const SLIDE = 20;
  const microphone = async () => {
    const context = new AudioContext();
    await context.resume();
    const out = context.createMediaStreamDestination();
    out.channelCount = 1;
    out.channelCountMode = 'explicit';
    const tone = context.createOscillator();
    const loudness = context.createGain();
    const wave = context.createOscillator();
    const depth = context.createGain();
    const from = context.currentTime;
    const begun = performance.now();
    made = () => ({ tone: context.currentTime - from, clock: (performance.now() - begun) / 1000 });
    tone.frequency.setValueAtTime(500, from);
    tone.frequency.linearRampToValueAtTime(500 + SLIDE * 600, from + 600);
    loudness.gain.value = 0.4;
    wave.frequency.value = 0.7;
    depth.gain.value = 0.25;
    wave.connect(depth).connect(loudness.gain);
    tone.connect(loudness).connect(out);
    tone.start();
    wave.start();
    const [track] = out.stream.getAudioTracks();
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      if (context.state !== 'closed') void context.close();
    };
    opened.push({ track, context, from });
    return out.stream;
  };

  const devices = [
    { kind: 'audioinput', deviceId: 'default', groupId: 'g1', label: 'Default' },
    { kind: 'audioinput', deviceId: 'tone-1', groupId: 'g1', label: 'Tone Microphone' },
    { kind: 'audioinput', deviceId: 'tone-2', groupId: 'g2', label: 'Second Microphone' },
  ];
  const replace = (name, value) =>
    Object.defineProperty(MediaDevices.prototype, name, { configurable: true, writable: true, value });
  const asked = [];
  replace('getUserMedia', async (constraints) => {
    asked.push(constraints);
    const id = constraints?.audio?.deviceId?.exact;
    if (!constraints?.audio || constraints.video)
      throw new DOMException('Only audio here.', 'NotAllowedError');
    if (id && !devices.some((d) => d.deviceId === id))
      throw new DOMException('No such microphone.', 'OverconstrainedError');
    return microphone();
  });
  replace('getDisplayMedia', () => Promise.reject(new DOMException('Not in a check.', 'NotAllowedError')));
  replace('enumerateDevices', () => Promise.resolve(devices));
  // How much sound the last microphone had made when its recording was told to stop, beside the time that had passed. A
  // short recording is the app's loss only when the tone itself kept up.
  const { stop: stopRecorder } = globalThis.MediaRecorder.prototype;
  globalThis.MediaRecorder.prototype.stop = function () {
    globalThis.voxletQuiet.atStop = made();
    return stopRecorder.call(this);
  };
  globalThis.voxletQuiet = { opened, asked, played, devices, SLIDE };
})();
