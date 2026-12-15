// Runs in the page before its own scripts: gives it `voxletNative` (apps/web/src/app/native.ts), the only way it
// reaches the desktop app. `__HOST__` is replaced by the version, the window style and what this computer can do.
(() => {
  const host = __HOST__;
  // A command that fails answers with a string; the page expects an `Error`.
  const call = (name, args) =>
    globalThis.__TAURI_INTERNALS__.invoke(name, args).catch((e) => {
      throw new Error(String(e));
    });
  const tell = (name, args) => void call(name, args).catch((e) => console.error(`${name} failed:`, e));

  // What the Electron version kept in its own storage, once; anything this version saved already wins. Microphones
  // are chosen by name now: the ids Chromium made up mean nothing here.
  const moved = (text) => {
    const settings = JSON.parse(text);
    if (settings?.inputDevice) settings.inputDevice = settings.inputLabel ?? null;
    return JSON.stringify(settings);
  };
  for (const [key, value] of Object.entries(host.imported))
    try {
      if (localStorage.getItem(key) === null)
        localStorage.setItem(key, key === 'voxlet.settings' ? moved(value) : value);
    } catch (e) {
      console.warn(`Couldn’t take over ${key}:`, e);
    }

  // Called by the Rust side as `__voxletHost.command(id)`; the page listens with `onCommand(fn)`.
  const listeners = { command: [], closeRequested: [], suspend: [], fullScreen: [], progress: [] };
  const on = (event) => (fn) => void listeners[event].push(fn);
  const send =
    (event) =>
    (...args) =>
      listeners[event].forEach((fn) => fn(...args));
  Object.defineProperty(globalThis, '__voxletHost', {
    value: Object.freeze(Object.fromEntries(Object.keys(listeners).map((event) => [event, send(event)]))),
  });

  // Bytes cross as they are, after a line of JSON with the rest of the call or the answer.
  const withBytes = (args, bytes) => {
    const head = new TextEncoder().encode(`${JSON.stringify(args)}\n`);
    const body = new Uint8Array(head.length + bytes.length);
    body.set(head);
    body.set(bytes, head.length);
    return body;
  };
  const splitBytes = (answer) => {
    const all = new Uint8Array(answer);
    const end = all.indexOf(10);
    return [JSON.parse(new TextDecoder().decode(all.subarray(0, end))), all.slice(end + 1)];
  };

  // What the computer plays, as left and right samples in turn. Absent where the web view captures it itself.
  const stream = Object.freeze({
    /** Starts it and answers the sample rate. */
    start: () => call('start_system_audio'),
    /** The sound since the last call; null when it has ended. */
    read: async () => {
      const answer = await call('read_system_audio');
      return new Uint8Array(answer, 0, 1)[0] ? new Float32Array(answer.slice(1)) : null;
    },
    stop: () => tell('stop_system_audio'),
  });

  Object.defineProperty(globalThis, 'voxletNative', {
    value: Object.freeze({
      version: host.version,
      chrome: host.chrome,
      setMenu: (items) => tell('set_menu', { items }),
      onCommand: on('command'),
      onCloseRequested: on('closeRequested'),
      closeAnswer: (answer) => tell('close_answer', { answer }),
      files: Object.freeze({
        list: (dir) => call('list_files', { dir }),
        read: async (path) => {
          const [head, bytes] = splitBytes(await call('read_file', { path }));
          return head.ok ? { ok: true, value: { bytes, version: head.version } } : head;
        },
        write: (path, bytes, opts) =>
          call('write_file', withBytes([path, opts?.expected ?? null, opts?.create === true], bytes)),
        move: (from, to) => call('move_file', { from, to }),
        remove: (path) => call('remove_file', { path }),
        makeDir: (path) => call('make_dir', { path }),
        removeDir: (path) => call('remove_dir', { path }),
      }),
      folder: Object.freeze({
        current: () => call('current_folder'),
        choose: () => call('choose_folder'),
        useDefault: () => call('use_default_folder'),
        defaultParent: host.defaultParent,
      }),
      onSuspend: on('suspend'),
      onFullScreen: on('fullScreen'),
      nasFetch: async ({ url, method, headers, body }) => {
        const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : (body ?? new Uint8Array());
        const request = withBytes({ url, method, headers, body: body != null }, bytes);
        const [head, answer] = splitBytes(await call('nas_fetch', request));
        return { ...head, body: answer };
      },
      transcribe: Object.freeze({
        check: (settings) => call('transcribe_check', { settings }),
        run: ({ job, audio, settings }) => call('transcribe', { job, audio, settings }),
        cancel: (job) => tell('transcribe_cancel', { job }),
        onProgress: on('progress'),
      }),
      mic: Object.freeze({
        ask: () => call('ask_for_mic'),
        names: () => call('mic_names'),
        openSettings: () => tell('open_mic_settings'),
      }),
      ...(host.systemAudio && {
        systemAudio: Object.freeze({
          allow: async () => ((await call('allow_system_audio')) ? 'granted' : 'denied'),
          openSettings: () => tell('open_system_audio_settings'),
          ...(host.systemAudioStream && { stream }),
        }),
      }),
    }),
  });

  // The web view's own right-click menu (spelling, Cut, Copy, Paste) belongs on text. The page opens its menus
  // itself; anywhere else the web view would offer to reload the page.
  addEventListener('contextmenu', (e) => {
    const field = e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]');
    if (!field && !getSelection()?.toString().trim()) e.preventDefault();
  });

  // Undo and Redo in a text field take back typing. On a Mac the menu bar does that for a web view, but the app's Undo
  // is there instead, which is about memos and often off.
  addEventListener('keydown', (e) => {
    if (host.chrome !== 'unified' || e.defaultPrevented || e.isComposing) return;
    if (!e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    const field = document.activeElement;
    if (!(field instanceof Element) || !field.matches('input, textarea')) return;
    e.preventDefault();
    document.execCommand(e.shiftKey ? 'redo' : 'undo');
  });

  // WebKit checks a link to a new window against the rule that the page never leaves the app, and drops it.
  // `window.open` skips that check and reaches the app, which opens the link in the browser.
  addEventListener('click', (e) => {
    const link = e.target instanceof Element && e.target.closest('a[target="_blank"]');
    if (!link || e.defaultPrevented) return;
    e.preventDefault();
    open(link.href);
  });

  // With no title bar, the top row drags the window and a double-click on it does what the title bar's does, also while
  // a dialog's shade covers it. Styles mark the places that drag (`--app-region: drag`) and the controls in them that
  // don't (`no-drag`).
  if (host.chrome === 'unified') {
    const region = (el) => getComputedStyle(el).getPropertyValue('--app-region').trim();
    const onTitleBar = (e) =>
      document.elementsFromPoint(e.clientX, e.clientY).map(region).find(Boolean) === 'drag';
    // The page hears nothing of it, or a dialog would take it for a click beside itself and close.
    for (const type of ['pointerdown', 'mousedown'])
      addEventListener(
        type,
        (e) => {
          if (e.button !== 0 || !onTitleBar(e)) return;
          e.stopImmediatePropagation();
          if (type === 'pointerdown') return;
          e.preventDefault();
          tell(e.detail === 2 ? 'title_bar_double_click' : 'drag_window');
        },
        true,
      );
  }
})();
