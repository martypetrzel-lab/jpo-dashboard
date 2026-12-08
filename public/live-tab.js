/* One poll per minute while this page can run; never hard-reload the workspace. */
(() => {
  const MINUTE = 60_000;
  const MAX_SEEN = 5_000;

  function start({ refresh }) {
    const baseTitle = document.title;
    const seen = new Set();
    let initialized = false;
    let unread = 0;
    let pending = false;
    let lastPoll = -Infinity;
    let lastRefresh = Date.now(); // The workspace already has its own initial data load.
    let timer;

    function refreshVisible() {
      if (document.hidden || Date.now() - lastRefresh < MINUTE) return;
      lastRefresh = Date.now();
      refresh();
    }

    async function poll() {
      if (pending) return;
      pending = true;
      lastPoll = Date.now();
      try {
        const response = await fetch('/api/events/recent-for-tab', {
          cache: 'no-cache', signal: AbortSignal.timeout(12_000)
        });
        if (!response.ok) return;
        const payload = await response.json();
        if (payload?.ok !== true || !Array.isArray(payload.ids)) return;
        let added = 0;
        for (const id of payload.ids) {
          if (typeof id !== 'string' || !id || seen.has(id)) continue;
          seen.add(id);
          if (initialized) added++;
        }
        while (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
        initialized = true;
        unread = (document.hidden ? unread : 0) + added;
        const label = unread === 1 ? '1 nový výjezd'
          : unread < 5 ? `${unread} nové výjezdy` : `${unread} nových výjezdů`;
        document.title = unread ? `🔔 ${label} | FireWatch CZ` : baseTitle;
      } catch {
        // Keep the last title/baseline until a successful check.
      } finally {
        pending = false;
      }
    }

    function tick() {
      clearTimeout(timer);
      timer = setTimeout(tick, MINUTE);
      refreshVisible();
      void poll();
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      refreshVisible();
      if (Date.now() - lastPoll >= MINUTE) tick();
    });
    tick();
  }

  window.FireWatchLiveTab = { start };
})();
