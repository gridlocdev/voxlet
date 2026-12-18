// Stands in for ffmpeg in the checks: copies the input (after -i) to the output (the last argument). Run through
// `ffmpeg` (sh) or `ffmpeg.cmd` (Windows), the way the app finds and runs the real tool on each system.
import { copyFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const input = args[args.indexOf('-i') + 1] ?? '';
const output = args.at(-1) ?? '';
if (!args.includes('-i') || !existsSync(input)) {
  console.error(`No such input: ${input}`);
  process.exit(1);
}
copyFileSync(input, output);
