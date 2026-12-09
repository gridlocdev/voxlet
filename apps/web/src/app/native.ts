/** What the desktop app's preload script puts on `window.voxletNative` (PRD §18). */
import type { NativeFiles, NativeMenuItem } from '@voxlet/ui';

/** The memo folder the desktop app has open. `missing`: the one chosen last time is gone. */
export interface NativeFolder {
  readonly path: string;
  readonly name: string;
  readonly missing: boolean;
}

export interface VoxletNative {
  readonly version: string;
  /** 'unified': the window has no title bar and the page draws the toolbar row in its place (macOS). */
  readonly chrome: 'unified' | 'native';
  /** Replaces the menu bar. */
  setMenu(items: readonly NativeMenuItem[]): void;
  /** A menu bar item was chosen. */
  onCommand(fn: (id: string) => void): void;
  /**
   * The window wants to close. Answer 'hold' while saving, then 'close', or 'stay' to keep it open. Without an
   * answer it closes after a while.
   */
  onCloseRequested(fn: () => void): void;
  closeAnswer(answer: 'hold' | 'close' | 'stay'): void;
  /** The open memo folder's files (PRD §3). */
  readonly files: NativeFiles;
  readonly folder: {
    /** The folder open now, the missing one, or null on first start. */
    current(): Promise<NativeFolder | null>;
    /** Asks for a folder; null when the user cancelled. */
    choose(): Promise<NativeFolder | null>;
    /** Opens the Voxlet folder in `defaultParent`, making it. */
    useDefault(): Promise<NativeFolder | null>;
    /** Where useDefault makes the folder: the root of iCloud Drive on a Mac that has it, else Documents. */
    readonly defaultParent?: 'iCloud Drive' | 'Documents';
  };
  /** The computer is going to sleep. */
  onSuspend(fn: () => void): void;
  /** The window entered or left full screen. */
  onFullScreen(fn: (full: boolean) => void): void;
  /** A call to the NAS server it syncs with (§12), made by the main process: `/api/` only. */
  nasFetch(req: NasRequest): Promise<NasReply>;
  /** whisper.cpp in the main process (§15). */
  readonly transcribe: {
    /** Null when the tools are there; else what Transcribe says. */
    check(settings: WhisperPaths): Promise<string | null>;
    run(req: { job: string; audio: string; settings: WhisperPaths }): Promise<{
      text: string;
      language: string;
      model: string;
    }>;
    cancel(job: string): void;
    onProgress(fn: (job: string, percent: number) => void): void;
  };
  /** The system's microphone permission (PRD §5.2). */
  readonly mic: {
    /** Asks macOS the first time; true when Voxlet may record. */
    ask(): Promise<boolean>;
    /** Opens System Settings at Privacy & Security › Microphone. */
    openSettings(): void;
  };
  /** Recording what the computer plays (§5.5). Absent where the system can't capture it. */
  readonly systemAudio?: SystemAudioAccess;
}

/** The desktop app's part in recording system audio (§5.5). */
export interface SystemAudioAccess {
  /**
   * Lets the page's next getDisplayMedia call have the system audio. 'tone': a headless run, which records a test
   * tone instead; 'denied': it can't be had.
   */
  allow(): Promise<'granted' | 'tone' | 'denied'>;
  /** Opens System Settings at Privacy & Security › Screen & System Audio Recording. */
  openSettings(): void;
}

/** Settings' paths for whisper-cli, ffmpeg and the model; empty looks for them. */
export interface WhisperPaths {
  readonly whisperCli: string;
  readonly ffmpeg: string;
  readonly model: string;
}

export interface NasRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array | string | null;
}

export interface NasReply {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** NasStore's fetch, through the bridge. The main process keeps its own timeout. */
export function bridgeFetch(native: VoxletNative): (url: string, init: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const body = init.body;
    const reply = await native.nasFetch({
      url,
      method: init.method ?? 'GET',
      headers: [...new Headers(init.headers)],
      body: typeof body === 'string' || body instanceof Uint8Array ? body : null,
    });
    const empty = reply.status === 204 || reply.status === 304;
    return new Response(empty ? null : (reply.body as Uint8Array<ArrayBuffer>), {
      status: reply.status,
      headers: reply.headers.map(([k, v]): [string, string] => [k, v]),
    });
  };
}

export function nativeBridge(): VoxletNative | null {
  return (globalThis as { voxletNative?: VoxletNative }).voxletNative ?? null;
}
