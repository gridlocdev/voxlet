import { browserRecorderHost, type InputDevice } from '@voxlet/ui';
import { describe, expect, it, vi } from 'vitest';
import { namedInputs, namedMicrophones } from '../src/index.ts';

const DESK: InputDevice = { id: 'a1', label: 'Desk Microphone' };
const HEADSET: InputDevice = { id: 'b2', label: 'Headset' };
const NAMES = ['Desk Microphone', 'Headset'];

/** The web view: it tells labels from the start, or only once it has opened a microphone. */
function webView(devices: readonly InputDevice[], tells: 'always' | 'once open') {
  let opened = tells === 'always';
  const opens: (string | undefined)[] = [];
  const stopped: (string | undefined)[] = [];
  const getUserMedia = vi.fn((c: MediaStreamConstraints) => {
    const asked = ((c.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined)?.exact;
    opened = true;
    opens.push(asked);
    const id = asked ?? devices[0]!.id;
    const track = { getSettings: () => ({ deviceId: id }), stop: () => stopped.push(id) };
    return Promise.resolve({
      id,
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream);
  });
  const list = () => Promise.resolve(opened ? devices : []);
  return { opens, stopped, list, host: { ...browserRecorderHost(), getUserMedia } };
}

const ask = (name?: string): MediaStreamConstraints => ({
  audio: { echoCancellation: true, ...(name && { deviceId: { exact: name } }) },
});

describe('microphones by name in the desktop app (PRD §5.2)', () => {
  it('lists the names the app tells, each once', async () => {
    expect(await namedInputs(() => Promise.resolve(['Headset', 'Desk Microphone', 'Headset']))).toEqual([
      { id: 'Headset', label: 'Headset' },
      { id: 'Desk Microphone', label: 'Desk Microphone' },
    ]);
  });

  it('opens the one with the name', async () => {
    const view = webView([DESK, HEADSET], 'always');
    const host = namedMicrophones(() => Promise.resolve(NAMES), view.host, view.list);
    await host.getUserMedia(ask('Headset'));
    expect(view.opens).toEqual(['b2']);
    expect(view.host.getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, deviceId: { exact: 'b2' } },
    });
  });

  it('leaves the system default to the web view', async () => {
    const view = webView([DESK, HEADSET], 'once open');
    const names = vi.fn(() => Promise.resolve(NAMES));
    await namedMicrophones(names, view.host, view.list).getUserMedia(ask());
    expect(view.opens).toEqual([undefined]);
    expect(names).not.toHaveBeenCalled();
  });

  it('finds it on the first recording too, when the web view tells no names yet', async () => {
    const view = webView([DESK, HEADSET], 'once open');
    const host = namedMicrophones(() => Promise.resolve(NAMES), view.host, view.list);
    const stream = await host.getUserMedia(ask('Headset'));
    expect(stream.id).toBe('b2');
    expect(view.opens).toEqual([undefined, 'b2']);
    expect(view.stopped, 'the other one is let go').toEqual(['a1']);
  });

  it('keeps the first one opened when that is the one', async () => {
    const view = webView([DESK, HEADSET], 'once open');
    const host = namedMicrophones(() => Promise.resolve(NAMES), view.host, view.list);
    expect((await host.getUserMedia(ask('Desk Microphone'))).id).toBe('a1');
    expect(view.opens).toEqual([undefined]);
    expect(view.stopped).toEqual([]);
  });

  it('says one isn’t connected without opening another', async () => {
    for (const names of [['Desk Microphone'], null]) {
      const view = webView([DESK], 'once open');
      const host = namedMicrophones(() => Promise.resolve(names), view.host, view.list);
      await expect(host.getUserMedia(ask('Headset'))).rejects.toMatchObject({ name: 'NotFoundError' });
      expect(view.opens).toEqual([]);
    }
  });

  it('says so too when the app knows it but the web view doesn’t', async () => {
    const view = webView([DESK], 'once open');
    const host = namedMicrophones(() => Promise.resolve(NAMES), view.host, view.list);
    await expect(host.getUserMedia(ask('Headset'))).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(view.stopped).toEqual(['a1']);
  });
});
