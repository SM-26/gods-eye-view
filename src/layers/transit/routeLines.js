// prism26: draw the route of one transit line ("where does my 22 go?").
//
// The line is the filtered one, else the selected vehicle's. Its shapes come
// from /api/transit/lines/<feedId>/<line> (src/sources/transitLines.js) and
// are draped on the ground in the vehicle's mode colour. One line at a time;
// a server still building its index (503) is asked again on the next sync.
import { drawOf } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { cssColor } from '../../render/color.js';
import { transitEntryLine } from './lineFilter.js';
import { TRANSIT_MODE_COLORS } from './policy.js';

const WIDTH_PX = 3;
const ALPHA = 0.85;
const RETRY_MS = 20_000;

export function createRouteLines({ state, services }) {
  let set = null;
  let shownKey = null; // `${feedId}/${line}` drawn now
  let wantedKey = null;
  let retryAt = 0;

  function drop() {
    set?.dispose();
    set = null;
    shownKey = null;
  }

  /** Feed and line to draw, or null. */
  function target() {
    if (!state._enabled) return null;
    const selected = state._vehicles.get(state._selectedKey);
    const line = state._line || transitEntryLine(state, selected);
    if (!line) return null;
    // A filtered line belongs to the active feed that can draw lines.
    const feed = selected
      ? state._activeFeeds.get(selected.feedId)
      : [...state._activeFeeds.values()].find((f) => f.staticGtfsUrl);
    if (!feed?.staticGtfsUrl) return null;
    const sample =
      selected && transitEntryLine(state, selected) === line
        ? selected
        : [...state._vehicles.values()].find(
            (entry) => transitEntryLine(state, entry) === line,
          );
    return { feed, line, mode: sample?.mode || 'unknown' };
  }

  async function sync() {
    const want = target();
    const key = want ? `${want.feed.id}/${want.line}` : null;
    if (key === shownKey) return;
    if (key === wantedKey && Date.now() < retryAt) return;
    wantedKey = key;
    if (!want) {
      drop();
      services.render.governorRequestRender?.('transit-route');
      return;
    }
    let body;
    try {
      const response = await fetch(
        `/api/transit/lines/${encodeURIComponent(want.feed.id)}/${encodeURIComponent(want.line)}`,
        { headers: { Accept: 'application/json' } },
      );
      if (response.status === 503) retryAt = Date.now() + RETRY_MS;
      if (!response.ok) return;
      body = await response.json();
    } catch {
      retryAt = Date.now() + RETRY_MS;
      return;
    }
    if (wantedKey !== key) return; // superseded while fetching
    const viewer = state._viewer;
    const port = viewer && !viewer.isDestroyed?.() ? drawOf(viewer) : null;
    if (!port) return;
    drop();
    const rgba =
      cssColor(TRANSIT_MODE_COLORS[want.mode] || TRANSIT_MODE_COLORS.unknown) ||
      [1, 1, 1, 1];
    const color = [rgba[0], rgba[1], rgba[2], ALPHA];
    set = port.lines({ id: `transit-route:${key}`, pickable: false, show: true });
    set?.set(
      (body.shapes || []).map((flat, index) => {
        const positions = [];
        for (let i = 0; i + 1 < flat.length; i += 2)
          positions.push(fromDegrees(flat[i + 1], flat[i], 0));
        return {
          id: `shape-${index}`,
          positions,
          widthPx: WIDTH_PX,
          mode: 'draped',
          style: { kind: 'solid', color },
          pickable: false,
        };
      }),
    );
    shownKey = key;
    services.render.governorRequestRender?.('transit-route');
  }

  return { sync, drop };
}
