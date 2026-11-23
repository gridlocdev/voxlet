/**
 * The metadata file beside each memo (PRD §3.2). `readMetadata` is the only way any code reads one: the app,
 * the server and the CLI all call it.
 */

export const METADATA_VERSION = 1;

export interface TranscriptInfo {
  readonly engine: string;
  readonly model: string;
  readonly language: string;
  readonly at: string;
  /** The audio was trimmed after this transcript was made (§7). */
  readonly beforeTrim?: true;
}

/** What a memo was recorded from (§5.5). A memo without it was recorded from the microphone. */
export const RECORDING_SOURCES = ['mic', 'system', 'both'] as const;
export type RecordingSource = (typeof RECORDING_SOURCES)[number];

export interface MemoMetadata {
  readonly id: string;
  readonly title: string;
  /** ISO 8601, UTC. */
  readonly created: string;
  readonly durationMs: number;
  /** The audio file's name in the same folder. */
  readonly audio: string;
  readonly mime: string;
  /** 400 peak levels, base64 (§3.2); empty until computed. */
  readonly peaks: string;
  /** What it was recorded from (§5.5); absent for memos made before 1.2, which were all `mic`. */
  readonly source?: RecordingSource;
  readonly transcript: TranscriptInfo | null;
  /** ISO 8601, UTC. */
  readonly modified: string;
  /** Keys Voxlet doesn't know, kept and written back in order. */
  readonly extra: Readonly<Record<string, unknown>>;
}

export type MetadataRead =
  | { readonly kind: 'ok'; readonly meta: MemoMetadata }
  | { readonly kind: 'newer'; readonly version: number }
  | { readonly kind: 'corrupt'; readonly reason: string };

const KNOWN = new Set([
  'voxlet',
  'id',
  'title',
  'created',
  'durationMs',
  'audio',
  'mime',
  'peaks',
  'source',
  'transcript',
  'modified',
]);

const isString = (v: unknown): v is string => typeof v === 'string';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?[+-]\d{2}:\d{2}$/;

/**
 * An ISO 8601 time in UTC, as the file keeps it. One another tool wrote with an offset (`+01:00`) is the same
 * instant, so it is read as that instant in UTC rather than refused or dropped.
 */
function utcTime(v: unknown): string | null {
  if (!isString(v)) return null;
  if (ISO.test(v)) return v;
  if (!ISO_WITH_OFFSET.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function transcriptOf(v: unknown): TranscriptInfo | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!isString(o.engine) || !isString(o.model) || !isString(o.language) || !isString(o.at)) return null;
  const info = { engine: o.engine, model: o.model, language: o.language, at: o.at };
  return o.beforeTrim === true ? { ...info, beforeTrim: true } : info;
}

/** Reads a metadata file's text. A newer format is refused; anything that isn't a memo is corrupt. */
export function readMetadata(text: string): MetadataRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    return { kind: 'corrupt', reason: e instanceof Error ? e.message : 'Not JSON.' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { kind: 'corrupt', reason: 'Not a JSON object.' };
  const o = raw as Record<string, unknown>;
  const version = o.voxlet;
  if (typeof version === 'number' && version > METADATA_VERSION) return { kind: 'newer', version };
  if (version !== METADATA_VERSION) return { kind: 'corrupt', reason: 'No "voxlet": 1.' };
  if (!isString(o.id) || !o.id) return { kind: 'corrupt', reason: 'No "id".' };
  if (!isString(o.audio) || !o.audio || o.audio.includes('/'))
    return { kind: 'corrupt', reason: 'No "audio" file name.' };
  const created = utcTime(o.created);
  if (!created) return { kind: 'corrupt', reason: 'No "created" time.' };
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (!KNOWN.has(k)) extra[k] = v;
  const source = RECORDING_SOURCES.find((s) => s === o.source);
  // A source this version doesn't know is kept as it was, like any other unknown value.
  if (o.source !== undefined && !source) extra.source = o.source;
  const duration = typeof o.durationMs === 'number' && Number.isFinite(o.durationMs) ? o.durationMs : 0;
  return {
    kind: 'ok',
    meta: {
      id: o.id,
      title: isString(o.title) && o.title.trim() ? o.title : 'Untitled',
      created,
      durationMs: Math.max(0, Math.round(duration)),
      audio: o.audio,
      mime: isString(o.mime) ? o.mime : '',
      peaks: isString(o.peaks) ? o.peaks : '',
      ...(source ? { source } : {}),
      transcript: transcriptOf(o.transcript),
      modified: utcTime(o.modified) ?? created,
      extra,
    },
  };
}

/** The metadata file's text: known keys in a fixed order, then the kept ones, 2-space indent, final newline. */
export function writeMetadata(meta: MemoMetadata): string {
  const out: Record<string, unknown> = {
    voxlet: METADATA_VERSION,
    id: meta.id,
    title: meta.title,
    created: meta.created,
    durationMs: meta.durationMs,
    audio: meta.audio,
    mime: meta.mime,
    peaks: meta.peaks,
  };
  if (meta.source) out.source = meta.source;
  if (meta.transcript) out.transcript = meta.transcript;
  out.modified = meta.modified;
  for (const [k, v] of Object.entries(meta.extra))
    if (!KNOWN.has(k) || (k === 'source' && !meta.source)) out[k] = v;
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * A memo id (§3.2): `m_` + the start time in UTC to the second + 6 hex digits. `random` gives three bytes'
 * worth (0 to 0xffffff); the caller supplies it so the engine stays deterministic in tests.
 */
export function newMemoId(startedAt: Date, random: number): string {
  const stamp = startedAt
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const hex = (Math.floor(random) & 0xffffff).toString(16).padStart(6, '0');
  return `m_${stamp}_${hex}`;
}
