import type { Settings } from '@voxlet/ui';
import type { AppController } from './controller.ts';

type PathKey = 'whisperCli' | 'ffmpeg' | 'whisperModel';

const PATHS: readonly {
  readonly key: PathKey;
  readonly label: string;
  readonly hint: string;
  readonly full?: string;
}[] = [
  { key: 'whisperCli', label: 'whisper-cli', hint: 'Empty: look on PATH' },
  { key: 'ffmpeg', label: 'ffmpeg', hint: 'Empty: look on PATH' },
  {
    key: 'whisperModel',
    label: 'Whisper model',
    hint: 'Empty: large-v3-turbo in ~/.cache',
    full: 'Empty: ~/.cache/voxlet/ggml-large-v3-turbo.bin',
  },
];

/** Settings → Transcription (PRD §15). The tool paths only matter in the desktop app, where whisper runs locally. */
export function TranscribeSettings({ app }: { readonly app: AppController }) {
  const s = app.settings.value;
  const save = (key: PathKey, value: string) => {
    const next = value.trim();
    if (next !== s[key]) app.update({ [key]: next } as Partial<Settings>);
  };
  return (
    <>
      <label class="vx-field">
        <span>Transcribe new recordings automatically</span>
        <input
          type="checkbox"
          checked={s.autoTranscribe}
          onChange={(e) => app.update({ autoTranscribe: e.currentTarget.checked })}
        />
      </label>
      {app.localTools &&
        PATHS.map((p) => (
          <label key={p.key} class="vx-field">
            <span>{p.label}</span>
            <input
              type="text"
              spellcheck={false}
              placeholder={p.hint}
              title={p.full}
              value={s[p.key]}
              onBlur={(e) => save(p.key, e.currentTarget.value)}
            />
          </label>
        ))}
    </>
  );
}
