import { describe, expect, it } from 'vitest';
import {
  CommandCatalog,
  SEQUENCE_MS,
  filterEntries,
  formatSequence,
  isSubmitKey,
  isUndoKey,
  listStep,
  parseSequence,
  sequenceAccelerator,
  type CommandSpec,
  type ShortcutEvent,
} from '../src/index.ts';

const key = (e: Partial<ShortcutEvent>): ShortcutEvent => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...e,
});

function catalog(extra: CommandSpec[] = []) {
  const ran: string[] = [];
  const spec = (id: string, shortcuts: string[], more: Partial<CommandSpec> = {}): CommandSpec => ({
    id,
    title: id,
    description: id,
    group: 'Edit',
    shortcuts,
    run: () => void ran.push(id),
    ...more,
  });
  const c = new CommandCatalog([
    spec('menu', ['mod+k', 'mod+p'], { global: true, group: 'View' }),
    spec('complete', ['space']),
    spec('edit', ['enter']),
    spec('undo', ['mod+z'], { global: true, group: 'Edit' }),
    spec('redo', ['mod+shift+z', 'mod+y'], { global: true, group: 'Edit' }),
    spec('shortcuts', ['?', 'mod+/'], { group: 'Help' }),
    spec('inbox', ['g i'], { group: 'View' }),
    spec('today', ['g t'], { group: 'View' }),
    spec('down', ['down', 'j'], { group: 'Edit' }),
    spec('extend', ['shift+down'], { group: 'Edit' }),
    ...extra,
  ]);
  return { c, ran };
}

const spec1 = (id: string, shortcuts: string[]): CommandSpec => ({
  id,
  title: id,
  description: id,
  group: 'Edit',
  shortcuts,
  run: () => undefined,
});

const id = (r: ReturnType<CommandCatalog['forEvent']>) =>
  r?.kind === 'run' ? r.command.id : (r?.kind ?? null);

describe('shortcuts', () => {
  it('mod is ⌘ on a Mac and Ctrl elsewhere', () => {
    const { c } = catalog();
    expect(id(c.forEvent(key({ key: 'k', metaKey: true }), 'list', 0, true))).toBe('menu');
    expect(id(c.forEvent(key({ key: 'k', ctrlKey: true }), 'list', 0, true))).toBeNull();
    expect(id(c.forEvent(key({ key: 'k', ctrlKey: true }), 'list', 0, false))).toBe('menu');
  });

  it('⌘Enter submits a dialog on a Mac, Ctrl+Enter elsewhere; plain or Shift+Enter does not', () => {
    expect(isSubmitKey(key({ key: 'Enter', metaKey: true }), true)).toBe(true);
    expect(isSubmitKey(key({ key: 'Enter', ctrlKey: true }), false)).toBe(true);
    expect(isSubmitKey(key({ key: 'Enter', ctrlKey: true }), true)).toBe(false);
    expect(isSubmitKey(key({ key: 'Enter' }), true)).toBe(false);
    expect(isSubmitKey(key({ key: 'Enter', metaKey: true, shiftKey: true }), true)).toBe(false);
  });

  it('⌘Z, ⇧⌘Z and ⌘Y are the undo keys on a Mac, with Ctrl elsewhere; plain Z or ⌥⌘Z are not', () => {
    expect(isUndoKey(key({ key: 'z', code: 'KeyZ', metaKey: true }), true)).toBe(true);
    expect(isUndoKey(key({ key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isUndoKey(key({ key: 'y', code: 'KeyY', ctrlKey: true }), false)).toBe(true);
    expect(isUndoKey(key({ key: 'z', code: 'KeyZ', ctrlKey: true }), true)).toBe(false);
    expect(isUndoKey(key({ key: 'z', code: 'KeyZ' }), true)).toBe(false);
    expect(isUndoKey(key({ key: 'Ω', code: 'KeyZ', metaKey: true, altKey: true }), true)).toBe(false);
  });

  it('extra modifiers stop a match; Shift is ignored for symbols such as ?', () => {
    const { c } = catalog();
    expect(id(c.forEvent(key({ key: 'z', metaKey: true, shiftKey: true }), 'list', 0, true))).toBe('redo');
    expect(id(c.forEvent(key({ key: 'ArrowDown', shiftKey: true }), 'list', 0, true))).toBe('extend');
    expect(id(c.forEvent(key({ key: 'j', altKey: true }), 'list', 0, true))).toBeNull();
    expect(id(c.forEvent(key({ key: '?', shiftKey: true, code: 'Slash' }), 'list', 0, true))).toBe(
      'shortcuts',
    );
  });

  it('plain keys only count in the list; global chords work in text fields', () => {
    const { c } = catalog();
    expect(id(c.forEvent(key({ key: ' ' }), 'text', 0, true))).toBeNull();
    expect(id(c.forEvent(key({ key: 'z', metaKey: true }), 'text', 0, true))).toBe('undo');
    expect(id(c.forEvent(key({ key: ' ' }), 'control', 0, true))).toBeNull();
    expect(id(c.forEvent(key({ key: 'Enter' }), 'control', 0, true))).toBeNull();
    expect(id(c.forEvent(key({ key: 'j' }), 'control', 0, true))).toBe('down');
    expect(id(c.forEvent(key({ key: ' ' }), 'list', 0, true))).toBe('complete');
  });

  it('two-key shortcuts wait for the second key, for a while', () => {
    const { c } = catalog();
    expect(id(c.forEvent(key({ key: 'g' }), 'list', 0, true))).toBe('wait');
    expect(id(c.forEvent(key({ key: 't' }), 'list', 100, true))).toBe('today');
    expect(id(c.forEvent(key({ key: 'g' }), 'list', 1000, true))).toBe('wait');
    expect(id(c.forEvent(key({ key: 'i' }), 'list', 1000 + SEQUENCE_MS + 1, true))).toBeNull();
    expect(id(c.forEvent(key({ key: 'g' }), 'text', 0, true))).toBeNull();
  });

  it('a pending first key is dropped when focus moves into a text field', () => {
    const { c } = catalog();
    expect(id(c.forEvent(key({ key: 'g' }), 'list', 0, true))).toBe('wait');
    expect(id(c.forEvent(key({ key: 'i' }), 'text', 100, true))).toBeNull();
  });

  it('digit keys work on layouts that need Shift to type a digit (AZERTY)', () => {
    const { c } = catalog([spec1('p1', ['1']), spec1('p3', ['3'])]);
    expect(id(c.forEvent(key({ key: '&', code: 'Digit1' }), 'list', 0, true))).toBe('p1');
    expect(id(c.forEvent(key({ key: '"', code: 'Digit3' }), 'list', 0, false))).toBe('p3');
    expect(id(c.forEvent(key({ key: '1', code: 'Digit1', shiftKey: true }), 'list', 0, true))).toBe('p1');
    // US Shift+1 types ! and is not 1.
    expect(id(c.forEvent(key({ key: '!', code: 'Digit1', shiftKey: true }), 'list', 0, true))).toBeNull();
  });

  it('are shown with the right key caps, and only single chords go in menus', () => {
    expect(formatSequence(parseSequence('mod+shift+z'), true)).toEqual(['⇧⌘Z']);
    expect(formatSequence(parseSequence('mod+shift+z'), false)).toEqual(['Ctrl+Shift+Z']);
    expect(formatSequence(parseSequence('g i'), true)).toEqual(['G', 'I']);
    expect(formatSequence(parseSequence('backspace'), true)).toEqual(['⌫']);
    expect(sequenceAccelerator(parseSequence('mod+k'))).toBe('CmdOrCtrl+K');
    expect(sequenceAccelerator(parseSequence('shift+down'))).toBe('Shift+Down');
    expect(sequenceAccelerator(parseSequence('g i'))).toBeNull();
  });
});

describe('the catalog', () => {
  it('runs enabled commands through the gate and keeps 5 recents', () => {
    let open = true;
    const { c, ran } = catalog([
      {
        id: 'off',
        title: 'Off',
        description: 'Off',
        group: 'Edit',
        run: () => undefined,
        enabled: () => false,
      },
    ]);
    expect(c.run('off')).toBe(false);
    c.gate = () => open;
    open = false;
    expect(c.run('undo')).toBe(false);
    open = true;
    for (const x of ['undo', 'redo', 'inbox', 'today', 'down', 'extend', 'undo']) c.run(x);
    expect(ran).toEqual(['undo', 'redo', 'inbox', 'today', 'down', 'extend', 'undo']);
    expect(c.recentIds).toEqual(['undo', 'extend', 'down', 'today', 'inbox']);
  });

  it('refuses duplicate ids', () => {
    expect(
      () =>
        new CommandCatalog(
          [1, 2].map(() => ({
            id: 'x',
            title: 'x',
            description: 'x',
            group: 'Edit' as const,
            run: () => undefined,
          })),
        ),
    ).toThrow();
  });
});

describe('the command menu', () => {
  const entries = [
    { id: 'today', title: 'Go to Today', group: 'View' },
    { id: 'inbox', title: 'Go to Inbox Memo', group: 'View' },
    { id: 'new', title: 'New Event', group: 'File' },
  ];

  const ids = (q: string, recent?: string[]) => filterEntries(entries, q, recent).map((e) => e.id);

  it('matches every word and puts recent commands first', () => {
    expect(ids('go in')).toEqual(['inbox']);
    expect(ids('file')).toEqual(['new']);
    expect(ids('', ['new', 'today'])).toEqual(['new', 'today', 'inbox']);
    expect(ids('go')).toEqual(['today', 'inbox']);
    expect(ids('go', ['inbox'])).toEqual(['inbox', 'today']);
  });

  it('ignores spaces, so a run-together or split query finds the same command', () => {
    expect(ids('newevent')).toEqual(['new']);
    expect(ids('new event')).toEqual(['new']);
    expect(ids('gotoinbox')).toEqual(['inbox']);
    expect(ids('goto inb')).toEqual(['inbox']);
  });

  it('ranks title matches over keyword matches, and finds letters in order last', () => {
    const more = [...entries, { id: 'add', title: 'Add Memo', group: 'File', keywords: 'new list' }];
    expect(filterEntries(more, 'new').map((e) => e.id)).toEqual(['new', 'add']);
    expect(filterEntries(more, 'newlist').map((e) => e.id)).toEqual(['add']);
    expect(ids('nwev')).toEqual(['new']);
    expect(ids('zzz')).toEqual([]);
  });

  it('puts word starts first, and drops matches inside a keyword or scattered letters of a short query', () => {
    const cmds = [
      {
        id: 'undo',
        title: 'Undo',
        group: 'Edit',
        keywords: 'restore back',
        description: 'Take back the last change: a rename, delete or trim.',
      },
      { id: 'delfolder', title: 'Delete Folder…', group: 'File' },
      { id: 'record', title: 'Start Recording', group: 'File' },
      { id: 'trim', title: 'Trim…', group: 'Edit', keywords: 'cut' },
      { id: 'transcribe', title: 'Transcribe', group: 'Edit' },
    ];
    const found = (q: string) => filterEntries(cmds, q).map((e) => e.id);
    expect(found('tr')).toEqual(['trim', 'transcribe']);
    expect(found('rec')).toEqual(['record']);
    expect(found('back')).toEqual(['undo']);
    expect(found('dlf')).toEqual(['delfolder']);
    expect(found('take back')).toEqual(['undo']);
  });
});

describe('list popups', () => {
  const k = (key: string, shiftKey = false) => ({
    key,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  });
  it('Tab and Shift+Tab move the highlight like ↓ and ↑, stopping at the ends', () => {
    expect(listStep(k('Tab'), 0, 3)).toBe(1);
    expect(listStep(k('ArrowDown'), 0, 3)).toBe(1);
    expect(listStep(k('Tab'), 2, 3)).toBe(2);
    expect(listStep(k('Tab', true), 2, 3)).toBe(1);
    expect(listStep(k('ArrowUp'), 2, 3)).toBe(1);
    expect(listStep(k('Tab', true), 0, 3)).toBe(0);
    expect(listStep(k('Tab'), 0, 0)).toBe(0);
    expect(listStep({ ...k('Tab'), ctrlKey: true }, 0, 3)).toBeUndefined();
    expect(listStep(k('Enter'), 0, 3)).toBeUndefined();
  });
});
