// A persistent HTTP/1.1 stream in every tab can exhaust the browser's entire
// connection pool. Elect one visible tab and relay only invalidations.
export function watchLibrary(onChange) {
  let active;
  function disconnect() {
    active?.abort();
    active = null;
  }

  function connect() {
    if (document.hidden) return disconnect();
    if (active) return;
    active = new AbortController();
    const { signal } = active;
    function poll() {
      if (signal.aborted) return;
      const timer = setInterval(onChange, 30000);
      signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    }
    if (!navigator.locks || typeof BroadcastChannel === 'undefined') return poll();
    const channel = new BroadcastChannel('photo-library');
    channel.onmessage = onChange;
    signal.addEventListener('abort', () => channel.close(), { once: true });

    function listen() {
      if (signal.aborted) return;
      const stream = new EventSource('/api/events?shared=1');
      stream.onmessage = () => {
        if (signal.aborted) return;
        onChange();
        channel.postMessage('changed');
      };
      return new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            stream.close();
            resolve();
          },
          { once: true },
        );
      });
    }

    navigator.locks.request('photo-library-stream', { signal }, listen).catch(poll);
  }

  function resume() {
    const wasInactive = !active;
    connect();
    if (wasInactive && active) onChange();
  }
  connect();
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', resume);
  return () => {
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('pagehide', disconnect);
    window.removeEventListener('pageshow', resume);
    disconnect();
  };
}
