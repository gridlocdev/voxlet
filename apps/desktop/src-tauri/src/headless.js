// Runs in the page of a headless run, after e2e/quiet.js. A window that is never shown draws no frames, so the page gets
// them from a timer. It can't open the system's file picker, which would show on the screen. What goes wrong on the
// page is kept for the check to read.
(() => {
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 16);
  globalThis.cancelAnimationFrame = clearTimeout;

  globalThis.filePickers = 0;
  for (const name of ['click', 'showPicker']) {
    const open = HTMLInputElement.prototype[name];
    HTMLInputElement.prototype[name] = function () {
      if (this.type !== 'file') return open.call(this);
      globalThis.filePickers += 1;
    };
  }

  const errors = (globalThis.pageErrors = []);
  const { error } = console;
  console.error = (...all) => {
    errors.push(all.map(String).join(' '));
    error(...all);
  };
  addEventListener('error', (e) => errors.push(String(e.message)));
  addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  addEventListener('securitypolicyviolation', (e) => errors.push(`${e.violatedDirective}: ${e.blockedURI}`));
})();
