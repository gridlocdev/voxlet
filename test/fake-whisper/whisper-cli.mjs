// Stands in for whisper.cpp's whisper-cli in the checks: prints progress, then writes a fixed transcript to
// <-of>.json. FAKE_WHISPER_SLEEP waits that many seconds between progress lines (for Cancel), FAKE_WHISPER_FAIL fails.
// Run through `whisper-cli` (sh) or `whisper-cli.cmd` (Windows), the way the app finds and runs the real tool.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const of = args[args.indexOf('-of') + 1] ?? '';
if (process.env.FAKE_WHISPER_FAIL) {
  console.error('error: failed to read the model');
  process.exit(3);
}
const pause = Number(process.env.FAKE_WHISPER_SLEEP ?? 0) * 1000;
for (const percent of [0, 40, 80, 100]) {
  console.error(`whisper_print_progress_callback: progress = ${percent}%`);
  if (pause) await sleep(pause);
}
const transcript = {
  result: { language: 'en' },
  transcription: [{ text: ' Remember the blue umbrella.' }, { text: ' Café on Friday at noon.' }],
};
writeFileSync(`${of}.json`, `${JSON.stringify(transcript)}\n`);
