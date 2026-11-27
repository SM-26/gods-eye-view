// prism26: GET /api/transit/alerts/<feedId> -> active service alerts as JSON.
//
// Only a registry `alertsUrl` is fetched (the browser names a feed id, never a
// URL), https only, no redirects, bytes capped, decoded server-side. One
// upstream request per feed per minute however many tabs ask, single-flight,
// and the last good answer is served for up to 30 minutes if upstream fails.
import { decodeServiceAlerts } from '../data/gtfsRealtimeAlerts.js';
import { transitRouteLabel } from '../data/transitFeeds.js';
import { readResponseBytesCapped } from './httpBody.js';

const TTL_MS = 60_000;
const STALE_MAX_MS = 30 * 60_000;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;

export function createTransitAlerts({ fetchImpl = fetch } = {}) {
  /** feedId -> {at, body} */
  const cache = new Map();
  const inFlight = new Map();

  async function refresh(feed) {
    const response = await fetchImpl(feed.alertsUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'User-Agent': 'gods-eye-view-transit-alerts/1.0 (prism26)',
        Accept: 'application/x-protobuf',
      },
    });
    if (!response.ok) throw new Error(`upstream HTTP ${response.status}`);
    const bytes = await readResponseBytesCapped(response, MAX_BYTES);
    const alerts = decodeServiceAlerts(bytes).map((alert) => ({
      ...alert,
      // The numbers riders read, next to the feed's own route ids.
      lines: [
        ...new Set(
          alert.routeIds.map((id) =>
            String(transitRouteLabel(feed, id)).toLowerCase(),
          ),
        ),
      ],
    }));
    const entry = {
      at: Date.now(),
      body: JSON.stringify({ feedId: feed.id, fetchedAt: Date.now(), alerts }),
    };
    cache.set(feed.id, entry);
    return entry;
  }

  /** @returns {Promise<{status: number, body: string}>} */
  async function answer(feed) {
    const cached = cache.get(feed.id);
    if (cached && Date.now() - cached.at < TTL_MS)
      return { status: 200, body: cached.body };
    let pending = inFlight.get(feed.id);
    if (!pending) {
      pending = refresh(feed).finally(() => inFlight.delete(feed.id));
      inFlight.set(feed.id, pending);
    }
    try {
      return { status: 200, body: (await pending).body };
    } catch (error) {
      if (cached && Date.now() - cached.at < STALE_MAX_MS)
        return { status: 200, body: cached.body };
      console.warn(`[transit-alerts] ${feed.id}: ${error.message}`);
      return {
        status: 503,
        body: JSON.stringify({ error: 'Alerts unavailable', feedId: feed.id }),
      };
    }
  }

  return { answer };
}
