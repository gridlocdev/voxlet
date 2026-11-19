import { useState } from 'preact/hooks';
import { Dialog } from '@voxlet/ui';

/**
 * A NAS server started with a token asks for it once (PRD §19); the browser keeps it. Shown before the window, so
 * nothing reads the folder without it.
 */
export function TokenPrompt({
  name,
  onToken,
}: {
  readonly name: string;
  readonly onToken: (t: string) => void;
}) {
  const [token, setToken] = useState('');
  const submit = () => {
    if (token.trim()) onToken(token.trim());
  };
  return (
    <Dialog
      title={`Open “${name}” on this server`}
      onClose={() => undefined}
      onSubmit={submit}
      actions={
        <button type="submit" class="vx-button vx-button-primary" disabled={!token.trim()}>
          Open
        </button>
      }
    >
      <label class="vx-field">
        <span>The server’s token (VOXLET_TOKEN)</span>
        <input
          type="password"
          autocomplete="current-password"
          value={token}
          onInput={(e) => setToken(e.currentTarget.value)}
        />
      </label>
    </Dialog>
  );
}
