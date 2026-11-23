/** Recording system audio in the desktop app (PRD §5.5): the recorder host that gets it from the main process. */
import { SYSTEM_AUDIO_REFUSED, SystemAudioError, browserRecorderHost, type RecorderHost } from '@voxlet/ui';
import type { SystemAudioAccess } from './native.ts';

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

/** The test tone a headless run records in place of the system audio. */
const TONE_HZ = 440;

/**
 * A recorder host whose system audio comes from the desktop app: the main process allows one getDisplayMedia
 * request, answers it with the system audio, and the video track that comes with it is stopped at once.
 */
export function desktopRecorderHost(
  access: SystemAudioAccess,
  base: RecorderHost = browserRecorderHost(),
): RecorderHost {
  let tone: AudioContext | null = null;
  return {
    ...base,
    getSystemAudio: async () => {
      const answer = await access.allow();
      if (answer === 'denied') throw new SystemAudioError(SYSTEM_AUDIO_REFUSED, true);
      if (answer === 'tone') {
        // One tone at a time: the last recording's is done with.
        await tone?.close();
        tone = base.makeContext();
        const osc = tone.createOscillator();
        osc.frequency.value = TONE_HZ;
        const out = tone.createMediaStreamDestination();
        osc.connect(out);
        osc.start();
        if (tone.state === 'suspended') await tone.resume();
        return out.stream;
      }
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
