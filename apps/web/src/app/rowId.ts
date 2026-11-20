/**
 * The element id of a memo's row in the list, for `aria-activedescendant`. A memo's key is its path, with spaces
 * and slashes, which an id can't hold; every character but letters, digits and `-` becomes `_<hex>_`, so two keys
 * never share an id.
 */
export function memoRowId(key: string): string {
  return `vx-memo-${key.replace(/[^A-Za-z0-9-]/gu, (ch) => `_${ch.codePointAt(0)!.toString(16)}_`)}`;
}
