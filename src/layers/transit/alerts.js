// prism26: service alerts (PID mimořádnosti) for the Transit layer.
//
// Polled at most once a minute per active feed that registers an alertsUrl,
// from /api/transit/alerts/<feedId>. Shown two ways: on the selected vehicle's
// card when an alert names its line, and in the layer row (lineFilter.js).

const POLL_MS = 60_000;
export const TRANSIT_ALERT_COLOR = '#f5a623';

/** Alerts that name `line` (a normalized rider-facing line), all when null. */
export function alertsForLine(state, line) {
  const all = [...(state._alerts?.values() || [])].flat();
  return line ? all.filter((alert) => alert.lines.includes(line)) : all;
}

/** Card lines for a vehicle on `line`: one warning per alert, header first. */
export function alertCardLines(state, line) {
  if (!line) return [];
  return alertsForLine(state, line)
    .slice(0, 3)
    .map((alert) => `⚠ ${alert.header}`);
}

export function createAlerts({ state, parts }) {
  state._alerts = new Map(); // feedId -> alerts[]
  const polledAt = new Map();

  async function pollFeed(feed) {
    const now = Date.now();
    if (now - (polledAt.get(feed.id) || 0) < POLL_MS) return;
    polledAt.set(feed.id, now);
    let body;
    try {
      const response = await fetch(
        `/api/transit/alerts/${encodeURIComponent(feed.id)}`,
        { headers: { Accept: 'application/json' } },
      );
      if (!response.ok) return;
      body = await response.json();
    } catch {
      return; // keep the last alerts; the next poll tries again
    }
    const alerts = Array.isArray(body?.alerts) ? body.alerts : [];
    const before = JSON.stringify(state._alerts.get(feed.id) || []);
    if (before === JSON.stringify(alerts)) return;
    state._alerts.set(feed.id, alerts);
    parts.selection.refreshSelectedCard(true);
    state._panel?.invalidate();
  }

  return {
    /** Called from the layer's update tick. */
    poll() {
      for (const feed of state._activeFeeds.values())
        if (feed.alertsUrl) void pollFeed(feed);
    },
  };
}
