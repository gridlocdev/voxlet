import { rovingCurrent } from '@voxlet/ui';

/** Gives the keyboard to the memo list's current row (§6.2); false when the list shows no rows. */
export function focusList(): boolean {
  const list = document.querySelector('.vx-memos');
  const row = list && rovingCurrent(list);
  row?.focus();
  return !!row;
}
