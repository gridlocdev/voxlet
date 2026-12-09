/** What the window shows and asks the platform for, shared by the controller and its parts. */

export interface Notice {
  readonly text: string;
  readonly tone?: 'error';
  /** Stays until dismissed or replaced. Errors are sticky. */
  readonly sticky?: boolean;
  readonly action?: { readonly label: string; readonly run: () => void };
}

/** How long a notice stays: 6 s, or 12 s with an action such as Undo (PRD §13). */
export const NOTICE_MS = 6_000;
export const NOTICE_ACTION_MS = 12_000;

/** Opening a memo folder on disk. Each resolves once the folder is open, or the user cancelled. */
export interface FolderChooser {
  choose(): Promise<void>;
  useDefault(): Promise<void>;
  /** The browser, where the default is the memos kept in the browser's own storage (PRD §18). */
  readonly inBrowser?: boolean;
  /** The desktop app: the folder useDefault makes Voxlet in, iCloud Drive or Documents (PRD §18). */
  readonly defaultParent?: 'iCloud Drive' | 'Documents';
}

/** The desktop app has no folder yet (first start), or the last one is gone (PRD §18). */
export interface FolderPrompt {
  /** The path of the folder that went missing; null on first start. */
  readonly missing: string | null;
}

/** The desktop app asks the system for the microphone before recording (PRD §5.2). */
export interface MicAccess {
  /** True when Voxlet may use the microphone. */
  ask(): Promise<boolean>;
  openSettings(): void;
}
