// prism26: show one transit line only ("where is my 22?").
//
// The line is the label riders see (PID `L22` -> `22`), lower-cased. It is set
// from the share link (`lo=j.n.22`) or from the chip the layer row offers once
// a vehicle is selected. Matching runs in rendering.refreshVisibility, so the
// models, DETECT labels and picks all follow the filter.
import { t } from '../../i18n/index.js';
import { transitRouteLabel } from '../../data/transitFeeds.js';
import { TRANSIT_ALERT_COLOR, alertsForLine } from './alerts.js';

/** Line text a link may carry: no `_` or `.`, which the `lo=` codec uses. */
export const TRANSIT_LINE_GRAMMAR = /^[0-9a-z-]{1,8}$/;

/** The normalized line, or null for "every line". */
export function normalizeTransitLine(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim().toLowerCase();
  return TRANSIT_LINE_GRAMMAR.test(raw) ? raw : null;
}

/** The rider-facing line of a vehicle entry, normalized, or null. */
export function transitEntryLine(state, entry) {
  const routeId = entry?.record?.routeId;
  if (typeof routeId !== 'string' || !routeId) return null;
  const feed = state._activeFeeds.get(entry.feedId) || null;
  return normalizeTransitLine(transitRouteLabel(feed, routeId));
}

/** Whether an entry passes the line filter. */
export function transitLineShown(state, entry) {
  return !state._line || transitEntryLine(state, entry) === state._line;
}

export function createLineFilter({ state, parts }) {
  function apply(line) {
    if (line === state._line) return true;
    state._line = line;
    parts.rendering.requestVisibility();
    void parts.routeLines?.sync();
    state._panel?.invalidate();
    return true;
  }
  return {
    getParams() {
      return { line: state._line };
    },
    setParams(params = {}) {
      if (!Object.hasOwn(params, 'line')) return true;
      return apply(normalizeTransitLine(params.line));
    },
    /**
     * One chip (clear the filter, or filter to the selected vehicle's line)
     * and the disruptions: on the filtered line in full, otherwise a count.
     */
    getRowControls() {
      const selected = state._vehicles.get(state._selectedKey);
      const line = state._line || transitEntryLine(state, selected);
      const legend = alertLegend();
      if (!line) return { chips: [], legend };
      const on = state._line === line;
      return {
        chips: [
          {
            id: 'transit-line',
            label: t('ONLY LINE {line}', { line: line.toUpperCase() }),
            title: on
              ? t('Show every line')
              : t('Show only line {line}', { line: line.toUpperCase() }),
            active: on,
            busy: false,
            disabled: false,
            state: on ? 'active' : 'idle',
            params: { line: on ? null : line },
          },
        ],
        legend,
      };
    },
  };

  function alertLegend() {
    if (state._line) {
      return alertsForLine(state, state._line)
        .slice(0, 4)
        .map((alert) => ({
          label: `⚠ ${alert.header}`.slice(0, 80),
          color: TRANSIT_ALERT_COLOR,
          blurb: [alert.description, alert.url].filter(Boolean).join(' · '),
        }));
    }
    const count = alertsForLine(state, null).length;
    return count
      ? [{ label: t('⚠ Disruptions'), color: TRANSIT_ALERT_COLOR, count }]
      : [];
  }
}
