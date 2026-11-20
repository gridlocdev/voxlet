import type { AppController } from './controller.ts';

/**
 * How a memo's transcription is going (PRD §15), in its row and under the player: “Transcribing” with dots that go
 * . .. ... while it works, and the percentage once whisper-cli reports one. Screen readers get the plain status.
 */
export function TranscribeStatus({
  app,
  memoKey,
  class: className,
}: {
  readonly app: AppController;
  readonly memoKey: string;
  readonly class: string;
}) {
  const status = app.transcribing.status(memoKey);
  const percent = app.transcribing.percent(memoKey);
  if (!status) return null;
  if (percent === null) return <span class={className}>{status}</span>;
  return (
    <span class={className}>
      <span class="vx-visually-hidden">{status}</span>
      <span aria-hidden="true">
        Transcribing
        <span class="vx-working-dots" />
        {percent > 0 && ` ${percent}%`}
      </span>
    </span>
  );
}
