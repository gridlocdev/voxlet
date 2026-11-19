/** How durations and dates read in the memo list (PRD §6.2). */
import type { LocalStamp } from './names.ts';

const DAY_MS = 86_400_000;

/** `0:48`, `12:05`, `1:02:09`. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** An instant's wall-clock parts in `timeZone` (the runtime's own zone when left out). */
export function localStamp(at: Date, timeZone?: string): LocalStamp {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

/** Whole days between two local dates (b − a). */
function dayDiff(a: LocalStamp, b: LocalStamp): number {
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS);
}

/**
 * The list's date (§6.2): `Today 14:32`, `Yesterday`, the weekday within the last 7 days, else `19 Nov 2026`.
 * `locale` and `timeZone` are left to the runtime in the app; tests pin them.
 */
export function formatListDate(created: Date, now: Date, locale?: string, timeZone?: string): string {
  const days = dayDiff(localStamp(created, timeZone), localStamp(now, timeZone));
  if (days === 0) {
    const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' }).format(
      created,
    );
    return `Today ${time}`;
  }
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7)
    return new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long' }).format(created);
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(created);
}
