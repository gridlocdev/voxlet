import { describe, expect, it } from 'vitest';
import { makeApp, record } from './helpers.ts';

describe('the player (PRD §6.3)', () => {
  it('drops the memo it had as soon as another is selected, so it never shows that memo’s times', async () => {
    const t = await makeApp();
    await record(t, 2000);
    await record(t, 3000);
    await t.app.whenSaved();
    const [longer, shorter] = t.app.memos.value;
    await t.app.select(shorter!.key);
    expect(t.app.player.current.value).toBe(shorter!.key);

    const loading = t.app.select(longer!.key);
    expect(t.app.player.current.value).toBeNull();
    expect(t.app.player.durationMs.value).toBe(0);
    await loading;
    expect(t.app.player.current.value).toBe(longer!.key);
    expect(t.app.player.durationMs.value).toBe(longer!.durationMs);
  });
});
