/**
 * Reading whisper.cpp's output (PRD §15): the JSON `whisper-cli -oj` writes, and the progress lines it prints.
 * Running it is the desktop main process's, the server's and the CLI's job; this only reads what it gives.
 */

export interface WhisperResult {
  /** One line per segment. */
  readonly text: string;
  /** The language whisper detected, as its code (`en`); empty when it didn't say. */
  readonly language: string;
}

/** What Transcribe says when a piece is missing. */
export const TRANSCRIBE_NEEDS =
  'Transcription needs whisper-cli, ffmpeg and a model. See docs/guides/transcription.md.';

/** The text and language in `whisper-cli -oj`'s JSON; null when it isn't that. */
export function readWhisperJson(json: string): WhisperResult | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as { result?: { language?: unknown }; transcription?: unknown };
  if (!Array.isArray(o.transcription)) return null;
  const lines = o.transcription
    .map((s: unknown) =>
      typeof s === 'object' && s !== null && typeof (s as { text?: unknown }).text === 'string'
        ? (s as { text: string }).text.trim()
        : '',
    )
    .filter(Boolean);
  const language = typeof o.result?.language === 'string' ? o.result.language : '';
  return { text: lines.length > 0 ? `${lines.join('\n')}\n` : '', language };
}

/** The percentage in one of `whisper-cli --print-progress`'s lines, or null for any other line. */
export function whisperProgress(line: string): number | null {
  const m = /progress\s*=\s*(\d{1,3})\s*%/.exec(line);
  return m ? Math.min(100, Number(m[1])) : null;
}

/** The model's name for the metadata (§3.2): its file name without `.bin`. */
export function modelName(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  return name.replace(/\.bin$/i, '');
}
