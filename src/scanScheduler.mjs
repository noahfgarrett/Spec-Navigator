// Coalesces rescan requests (watcher events, window focus, Rescan now) so scans never overlap.
// request() waits `debounceMs` after the last call; request({immediate: true}) skips the wait.
// A request that lands while a scan runs queues exactly one follow-up for when the run ends: debounced,
// or straight away if any of the queued requests was immediate.
// `run` failures are contained here: the caller reports them inside `run`.

export function createScanScheduler({debounceMs, run}) {
  const delay = Math.max(0, Number(debounceMs) || 0);
  let timer = null;
  let running = false;
  let queued = false;
  let queuedImmediate = false;
  let disposed = false;

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function finish() {
    running = false;
    if (disposed || !queued) return;
    const immediate = queuedImmediate;
    queued = false;
    queuedImmediate = false;
    clearTimer();
    if (immediate) start();
    else timer = setTimeout(() => fire(false), delay);
  }

  function start() {
    running = true;
    queued = false;
    queuedImmediate = false;
    let result;
    try { result = Promise.resolve(run()); }
    catch (error) { result = Promise.reject(error); }
    result.then(finish, finish);
  }

  function fire(immediate = false) {
    timer = null;
    if (disposed) return;
    if (running) {
      queued = true;
      queuedImmediate = queuedImmediate || immediate;
      return;
    }
    start();
  }

  return {
    request(options = {}) {
      if (disposed) return;
      clearTimer();
      if (options.immediate) fire(true);
      else timer = setTimeout(() => fire(false), delay);
    },
    get running() { return running; },
    dispose() {
      disposed = true;
      queued = false;
      queuedImmediate = false;
      clearTimer();
    }
  };
}
