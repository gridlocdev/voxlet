import { searchWords, wordRanges, type Memo } from '@voxlet/core';
import type { ComponentChildren } from 'preact';
import type { AppController } from './controller.ts';
import { TranscribeStatus } from './TranscribeStatus.tsx';

/** The text with the search's words marked (§16). */
function marked(text: string, query: string): ComponentChildren[] {
  const parts: ComponentChildren[] = [];
  let at = 0;
  for (const [start, end] of wordRanges(searchWords(query), text)) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={start}>{text.slice(start, end)}</mark>);
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** The selected memo's transcript under the player (PRD §15), or how its transcription is going. */
export function Transcript({ app, memo }: { readonly app: AppController; readonly memo: Memo }) {
  const status = app.transcribing.status(memo.key);
  const text = app.transcripts.value.get(memo.key);
  if (status)
    return (
      <p class="vx-transcript-status">
        <TranscribeStatus app={app} memoKey={memo.key} class="vx-transcript-status-text" />
      </p>
    );
  if (text === undefined || !memo.meta?.transcript) return null;
  return (
    <section class="vx-transcript" aria-label="Transcript">
      {memo.meta.transcript.beforeTrim && (
        <p class="vx-transcript-note">The transcript is from before the trim.</p>
      )}
      <p class="vx-transcript-text">{marked(text.trim(), app.sidebar.query.value)}</p>
    </section>
  );
}
