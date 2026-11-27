/**
 * @module gtfsRealtimeAlerts
 * @description prism26: minimal GTFS-Realtime ServiceAlerts decoder.
 *
 * The sibling of gtfsRealtime.js (VehiclePositions), with the same rules: pbf
 * straight off the wire, field numbers are the contract, decoding is bounded.
 *
 *   FeedEntity       1 id, 5 alert
 *   Alert            1 active_period[], 5 informed_entity[], 6 cause, 7 effect,
 *                    8 url, 10 header_text, 11 description_text
 *   TimeRange        1 start, 2 end
 *   EntitySelector   1 agency_id, 2 route_id, 3 route_type, 4 trip, 5 stop_id
 *   TranslatedString 1 translation[] -> 1 text, 2 language
 *
 * Pure: safe to import from the browser, the Vite proxy and node:test.
 */
import { PbfReader } from 'pbf';

export const ALERTS_MAX = 500;
const MAX_TEXT = 4000;
const MAX_ID = 64;
const MAX_ENTITIES_PER_ALERT = 200;

/** GTFS-RT Alert.Effect, the ones a rider can act on. */
const EFFECTS = Object.freeze({
  1: 'NO_SERVICE',
  2: 'REDUCED_SERVICE',
  3: 'SIGNIFICANT_DELAYS',
  4: 'DETOUR',
  5: 'ADDITIONAL_SERVICE',
  6: 'MODIFIED_SERVICE',
  7: 'OTHER_EFFECT',
  8: 'UNKNOWN_EFFECT',
  9: 'STOP_MOVED',
  10: 'NO_EFFECT',
  11: 'ACCESSIBILITY_ISSUE',
});

function boundedString(pbf, max) {
  const text = pbf.readString();
  return text.length > max ? text.slice(0, max) : text;
}

function readTranslation(tag, out, pbf) {
  if (tag === 1) out.text = boundedString(pbf, MAX_TEXT);
  else if (tag === 2) out.language = boundedString(pbf, 16);
}

function readTranslatedString(tag, out, pbf) {
  if (tag === 1) out.push(pbf.readMessage(readTranslation, {}));
}

function readTimeRange(tag, out, pbf) {
  if (tag === 1) out.start = pbf.readVarint();
  else if (tag === 2) out.end = pbf.readVarint();
}

function readEntitySelector(tag, out, pbf) {
  if (tag === 2) out.routeId = boundedString(pbf, MAX_ID);
  else if (tag === 3) out.routeType = pbf.readVarint();
  else if (tag === 5) out.stopId = boundedString(pbf, MAX_ID);
}

function readAlert(tag, alert, pbf) {
  if (tag === 1) alert.periods.push(pbf.readMessage(readTimeRange, {}));
  else if (tag === 5) {
    if (alert.entities.length < MAX_ENTITIES_PER_ALERT)
      alert.entities.push(pbf.readMessage(readEntitySelector, {}));
  } else if (tag === 7) alert.effect = pbf.readVarint();
  else if (tag === 8) alert.url = pbf.readMessage(readTranslatedString, []);
  else if (tag === 10) alert.header = pbf.readMessage(readTranslatedString, []);
  else if (tag === 11)
    alert.description = pbf.readMessage(readTranslatedString, []);
}

function readEntity(tag, entity, pbf) {
  if (tag === 1) entity.id = boundedString(pbf, MAX_ID);
  else if (tag === 5)
    entity.alert = pbf.readMessage(readAlert, { periods: [], entities: [] });
}

function readFeed(tag, feed, pbf) {
  if (tag === 2 && feed.entities.length < ALERTS_MAX)
    feed.entities.push(pbf.readMessage(readEntity, {}));
}

/** The translation in `language`, else the first one, else null. */
function pick(translations, language) {
  if (!Array.isArray(translations) || !translations.length) return null;
  const wanted = translations.find((item) => item.language === language);
  const text = (wanted || translations[0]).text;
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

/** Only https links leave the server. */
function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Decode a ServiceAlerts FeedMessage into plain alerts that are active at
 * `nowS` (unix seconds): `{id, header, description, url, effect, routeIds,
 * stopIds, start, end}`. Text prefers `language` (feeds name it `cs`, `en`...).
 * @param {Uint8Array} bytes
 * @param {{nowS?: number, language?: string}} [options]
 * @returns {object[]}
 */
export function decodeServiceAlerts(
  bytes,
  { nowS = Math.floor(Date.now() / 1000), language = 'cs' } = {},
) {
  const feed = new PbfReader(bytes).readFields(readFeed, { entities: [] });
  const alerts = [];
  for (const { id, alert } of feed.entities) {
    if (!alert) continue;
    const active =
      !alert.periods.length ||
      alert.periods.some(
        ({ start = 0, end = 0 }) =>
          (!start || start <= nowS) && (!end || nowS < end),
      );
    if (!active) continue;
    const header = pick(alert.header, language);
    if (!header) continue;
    const routeIds = [
      ...new Set(alert.entities.map((e) => e.routeId).filter(Boolean)),
    ];
    const stopIds = [
      ...new Set(alert.entities.map((e) => e.stopId).filter(Boolean)),
    ];
    const starts = alert.periods.map((p) => p.start).filter(Boolean);
    const ends = alert.periods.map((p) => p.end).filter(Boolean);
    alerts.push({
      id: id || null,
      header,
      description: pick(alert.description, language),
      url: safeUrl(pick(alert.url, language)),
      effect: EFFECTS[alert.effect] || null,
      routeIds,
      stopIds,
      start: starts.length ? Math.min(...starts) : null,
      end: ends.length ? Math.max(...ends) : null,
    });
  }
  return alerts;
}
