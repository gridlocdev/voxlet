/** Recording system audio in the desktop app (PRD §5.5): the recorder host that gets it from the app. */
import { SYSTEM_AUDIO_REFUSED, SystemAudioError, browserRecorderHost, type RecorderHost } from '@voxlet/ui';
import type { SoundStream, SystemAudioAccess } from './native.ts';

/**
 * What the computer plays, as it plays it (PRD §5.5): none of the call processing meant for a microphone, which
 * would duck, gate and thin out music, and both channels.
 */
export const SYSTEM_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
};

/** How far ahead of the clock sound is laid out, in seconds: what a busy moment may take without a gap. */
const LEAD = 0.25;
/** A sound card that runs faster than the clock, or a page that was held up, must not add up to more than this. */
const MOST_LEAD = 1;

/**
 * A recorder host whose system audio comes from the desktop app. On a Mac the app captures it and the page plays its
 * samples into a stream that nobody hears; elsewhere the web view shares the screen with its sound, and the video
 * track that comes with it is stopped at once.
 */
export function desktopRecorderHost(
  access: SystemAudioAccess,
  base: RecorderHost = browserRecorderHost(),
): RecorderHost {
  return {
    ...base,
    getSystemAudio: async () => {
      if ((await access.allow()) === 'denied') throw new SystemAudioError(SYSTEM_AUDIO_REFUSED, true);
      if (access.stream) return playedInto(access.stream, (options) => base.makeContext(options));
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: SYSTEM_AUDIO_CONSTRAINTS,
      });
      for (const track of stream.getVideoTracks()) {
        track.stop();
        stream.removeTrack(track);
      }
      return stream;
    },
  };
}

/**
 * A stream of what `sound` sends, until its track is stopped. While nothing comes (nothing plays) the context's clock
 * goes on, so a pause is as long in the recording. The track ends when the sound does.
 */
async function playedInto(
  sound: SoundStream,
  makeContext: (options: AudioContextOptions) => AudioContext,
): Promise<MediaStream> {
  const rate = await sound.start();
  // At the sound's own rate, so pieces meet without a seam.
  const context = makeContext({ sampleRate: rate });
  const out = context.createMediaStreamDestination();
  out.channelCount = 2;
  const track = out.stream.getAudioTracks()[0]!;
  let open = true;
  const stopTrack = track.stop.bind(track);
  const close = () => {
    stopTrack();
    if (!open) return;
    open = false;
    sound.stop();
    context.close().catch((e: unknown) => console.warn('Couldn’t close the system audio:', e));
  };
  track.stop = close;

  /** The frame the next piece starts at, on the context's clock. */
  let next = 0;
  const play = (samples: Float32Array) => {
    const frames = samples.length / 2;
    const now = Math.ceil(context.currentTime * rate);
    if (next <= now) next = now + Math.round(LEAD * rate);
    else if (next > now + MOST_LEAD * rate) return;
    const buffer = context.createBuffer(2, frames, rate);
    for (let channel = 0; channel < 2; channel++) {
      const to = buffer.getChannelData(channel);
      for (let i = 0; i < frames; i++) to[i] = samples[2 * i + channel]!;
    }
    const piece = context.createBufferSource();
    piece.buffer = buffer;
    piece.connect(out);
    piece.start(next / rate);
    next += frames;
  };
  const listen = async () => {
    try {
      while (open) {
        const samples = await sound.read();
        if (!samples) break;
        if (open && samples.length > 0) play(samples);
      }
    } catch (e) {
      console.error('The system audio stopped:', e);
    }
    if (!open) return;
    close();
    track.dispatchEvent(new Event('ended'));
  };
  if (context.state === 'suspended') await context.resume();
  void listen();
  return out.stream;
}
