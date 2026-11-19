// Synthetic audio for the scenarios: the fake microphone's input and the fixture memos. Nothing here comes from a
// real microphone.

/** A mono 16-bit WAV of a tone that rises and falls in loudness, so the waveform has a shape; silent from `quiet[0]` to `quiet[1]` seconds. */
export function toneWav(
  seconds: number,
  quiet?: readonly [number, number],
  hz = 440,
  rate = 16_000,
): Uint8Array {
  const samples = Math.round(seconds * rate);
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const hushed = quiet && t >= quiet[0] && t < quiet[1];
    const loudness = hushed ? 0 : 0.2 + 0.6 * Math.abs(Math.sin((Math.PI * t) / 1.5));
    view.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * hz * t) * loudness * 32_000), true);
  }
  return out;
}

/** The metadata file for a fixture memo (PRD §3.2). */
export function memoJson(memo: {
  readonly title: string;
  readonly created: string;
  readonly durationMs: number;
  readonly audio: string;
  readonly id: string;
}): string {
  return `${JSON.stringify(
    {
      voxlet: 1,
      id: memo.id,
      title: memo.title,
      created: memo.created,
      durationMs: memo.durationMs,
      audio: memo.audio,
      mime: 'audio/wav',
      peaks: '',
      modified: memo.created,
    },
    null,
    2,
  )}\n`;
}
