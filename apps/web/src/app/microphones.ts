/**
 * Choosing a microphone in the desktop app (PRD §5.3). The web view on a Mac tells its page neither names nor ids until
 * it has recorded once, and the ids may change, so here a microphone goes by its name. The app lists the names; the
 * web view's id for one is looked up when a recording starts.
 */
import { browserInputs, type InputDevice, type RecorderHost } from '@voxlet/ui';

/** The names of the microphones connected now; null where the web view tells them itself. */
export type MicrophoneNames = () => Promise<readonly string[] | null>;

/** What Settings lists. */
export async function namedInputs(names: MicrophoneNames): Promise<InputDevice[]> {
  const known = (await names()) ?? (await browserInputs()).map((d) => d.label);
  return [...new Set(known)].map((name) => ({ id: name, label: name }));
}

const missing = () => new DOMException('That microphone isn’t connected.', 'NotFoundError');

/** `base`, opening the microphone whose name is asked for as its `deviceId`. */
export function namedMicrophones(
  names: MicrophoneNames,
  base: RecorderHost,
  list: () => Promise<readonly InputDevice[]> = browserInputs,
): RecorderHost {
  return {
    ...base,
    async getUserMedia(constraints) {
      const audio = typeof constraints.audio === 'object' ? constraints.audio : {};
      const asked = audio.deviceId;
      const name = typeof asked === 'object' && 'exact' in asked ? asked.exact : undefined;
      if (typeof name !== 'string') return base.getUserMedia(constraints);
      const open = (exact: string) =>
        base.getUserMedia({ ...constraints, audio: { ...audio, deviceId: { exact } } });
      const find = async () => (await list()).find((d) => d.label === name)?.id;

      const id = await find();
      if (id !== undefined) return open(id);
      // Not connected, or the web view isn't telling yet: it does while a microphone is open.
      const connected = await names();
      if (!connected?.includes(name)) throw missing();
      const { deviceId: _, ...anyMic } = audio;
      const first = await base.getUserMedia({ ...constraints, audio: anyMic });
      const told = await find();
      const track = first.getAudioTracks()[0];
      if (told !== undefined && track?.getSettings().deviceId === told) return first;
      for (const t of first.getTracks()) t.stop();
      if (told === undefined) throw missing();
      return open(told);
    },
  };
}
