// A persistent HTTP/1.1 stream in every tab can exhaust the browser's entire
// connection pool. Elect one visible tab and relay only invalidations.
export function watchLibrary(onChange, onNavigate) {
  let active, disposed = false;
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
    let pending, fallback;
    const destinations = ['review', 'discarded', 'settings'];
    async function claim() {
      if (signal.aborted || document.hidden || !pending) return;
      const ticket = pending;
      pending = null;
      clearTimeout(fallback);
      try {
        const response = await fetch('/api/navigation', {
          // A tab can lose visibility while claiming. Complete the command
          // in that tab even if its event stream disconnects in the meantime.
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: ticket.id }),
        });
        if (response.status !== 200) return;
        const { view } = await response.json();
        if (!disposed && destinations.includes(view)) {
          if (!signal.aborted) channel.postMessage({ claimed: ticket.id });
          onNavigate(view);
        }
      } catch {
        /* A reconnect will redeliver an unclaimed shortcut. */
      }
    }
    window.addEventListener('focus', claim, { signal });
    signal.addEventListener('abort', () => clearTimeout(fallback), { once: true });
    function receive(data) {
      if (signal.aborted) return;
      if (data === 'changed') onChange();
      else if (data?.claimed && data.claimed === pending?.id) {
        clearTimeout(fallback);
        pending = null;
      } else if (data === 'sync') {
        if (pending) channel.postMessage(pending);
      } else if (data?.id && destinations.includes(data.view)) {
        pending = data;
        clearTimeout(fallback);
        if (document.hasFocus()) void claim();
        // Address-bar focus doesn't count as document focus. Allow a moment
        // for the foreground tab to win before falling back to a visible tab.
        else fallback = setTimeout(claim, 800);
      } else if (document.hasFocus() && destinations.includes(data)) onNavigate(data);
    }
    channel.onmessage = (event) => receive(event.data);
    channel.postMessage('sync');
    signal.addEventListener('abort', () => channel.close(), { once: true });

    function listen() {
      if (signal.aborted) return;
      const stream = new EventSource('/api/events?shared=1');
      function relay(data) {
        if (signal.aborted) return;
        receive(data);
        channel.postMessage(data);
      }
      stream.onmessage = () => relay('changed');
      stream.addEventListener('navigate', (event) =>
        relay(event.lastEventId ? { id: event.lastEventId, view: event.data } : event.data),
      );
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
    disposed = true;
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('pagehide', disconnect);
    window.removeEventListener('pageshow', resume);
    disconnect();
  };
}
