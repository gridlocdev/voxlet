import { EbmlIds as Ids, ebmlElement as element, uintBytes, writeWebm } from '@voxlet/core';

/** A finished WebM of `frames` made-up 20 ms frames, frame i holding the byte i % 256. */
export function webmFixture(frames: number): Uint8Array {
  const text = (s: string) => new TextEncoder().encode(s);
  return writeWebm({
    header: element(Ids.EBML, element(0x4282, text('webm'))),
    timecodeScale: 1_000_000,
    muxingApp: 'Test',
    writingApp: 'Test',
    tracks: element(Ids.Tracks, element(0xae, element(0xd7, uintBytes(1)), element(0x86, text('A_OPUS')))),
    blocks: Array.from({ length: frames }, (_, i) => ({
      id: Ids.SimpleBlock,
      body: Uint8Array.from([0x81, 0, 0, 0x80, i % 256]),
      time: i * 20,
      track: 1,
    })),
  });
}
