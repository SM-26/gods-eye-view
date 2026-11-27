// prism26: GET /api/transit/lines/<feedId>/<line> -> that line's route shapes.
//
// For a feed with a `staticGtfsUrl` (pid-praha: data.pid.cz/PID_GTFS.zip, CC BY).
// The GTFS is fetched lazily, on the first request, at most once a day, and
// only when its Last-Modified moved. routes/trips/shapes are streamed out of
// the zip (the rail pack script's reader) into a per-line index, written to
// `.gev-cache/transit-lines/<feed>.json` so a restart reads it back instead of
// downloading again. Lines are keyed by the label riders see (feed.routeLabel),
// the same text the line filter and the vehicles use.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { transitRouteLabel } from '../../src/data/transitFeeds.js';

const PACK_VERSION = 1;
const MAX_AGE_MS = 24 * 3600_000;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** Round to 1e-5 degrees (about a metre): smaller JSON, same line. */
const round = (value) => Math.round(value * 1e5) / 1e5;

/**
 * The rail pack script's zip and CSV readers, loaded at run time: Vite bundles
 * this file into its config with esbuild, which cannot inline a script that
 * starts with a shebang.
 */
let zipTools = null;
function loadZipTools() {
  zipTools ||= import(
    pathToFileURL(path.join(process.cwd(), 'scripts', 'build-rail-paths.mjs'))
      .href
  );
  return zipTools;
}

function zipEntry(zip, base) {
  for (const entry of zip.entries.values())
    if (entry.name.split('/').pop() === base) return entry;
  throw new Error(`${base} missing from GTFS`);
}

async function csv(zip, base, onRow) {
  const { entryStream, readCsv } = await loadZipTools();
  return readCsv(await entryStream(zip, zipEntry(zip, base)), onRow);
}

/**
 * Build `{line: {shapes: [[lat, lon, ...]]}}` from GTFS rows.
 * @param {(file: string, onRow: (row: object) => void) => Promise<unknown>} rows
 *   Streams one GTFS file's rows (from a zip in production).
 */
export async function buildLineIndex(rows, feed) {
  const lineOfRoute = new Map();
  await rows('routes.txt', (row) => {
    const label = String(transitRouteLabel(feed, row.route_id) || '')
      .trim()
      .toLowerCase();
    if (label) lineOfRoute.set(row.route_id, label);
  });
  const lineOfShape = new Map();
  await rows('trips.txt', (row) => {
    const line = lineOfRoute.get(row.route_id);
    if (line && row.shape_id) lineOfShape.set(row.shape_id, line);
  });
  const points = new Map(); // shape_id -> [[seq, lat, lon], ...]
  await rows('shapes.txt', (row) => {
    if (!lineOfShape.has(row.shape_id)) return;
    let list = points.get(row.shape_id);
    if (!list) points.set(row.shape_id, (list = []));
    list.push([
      Number(row.shape_pt_sequence),
      round(Number(row.shape_pt_lat)),
      round(Number(row.shape_pt_lon)),
    ]);
  });
  const lines = {};
  for (const [shapeId, list] of points) {
    list.sort((a, b) => a[0] - b[0]);
    const flat = [];
    for (const [, lat, lon] of list)
      if (Number.isFinite(lat) && Number.isFinite(lon)) flat.push(lat, lon);
    if (flat.length < 4) continue;
    const line = lineOfShape.get(shapeId);
    const entry = (lines[line] ||= { shapes: [], seen: new Set() });
    const key = flat.join(',');
    // ponytail: identical variants dropped only; near-duplicates stay, which
    // just draws over itself. Merge shared segments if the payload hurts.
    if (entry.seen.has(key)) continue;
    entry.seen.add(key);
    entry.shapes.push(flat);
  }
  for (const entry of Object.values(lines)) delete entry.seen;
  return lines;
}

export function createTransitLines({
  fetchImpl = fetch,
  cacheDir = path.join(process.cwd(), '.gev-cache', 'transit-lines'),
} = {}) {
  const packs = new Map(); // feedId -> {builtAt, lastModified, lines}
  const building = new Map();

  async function download(feed, target) {
    const response = await fetchImpl(feed.staticGtfsUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': 'gods-eye-view-transit-lines/1.0 (prism26)' },
    });
    if (!response.ok) throw new Error(`GTFS HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length'));
    if (declared > MAX_ZIP_BYTES) throw new Error('GTFS too large');
    let seen = 0;
    const capped = Readable.fromWeb(response.body).on('data', (chunk) => {
      seen += chunk.length;
      if (seen > MAX_ZIP_BYTES) capped.destroy(new Error('GTFS too large'));
    });
    await pipeline(capped, createWriteStream(target));
    return response.headers.get('last-modified');
  }

  async function build(feed) {
    const file = path.join(cacheDir, `${feed.id}.json`);
    let pack = packs.get(feed.id);
    if (!pack) {
      try {
        pack = JSON.parse(await readFile(file, 'utf8'));
        if (pack.version !== PACK_VERSION) pack = null;
      } catch {
        pack = null;
      }
    }
    if (pack && Date.now() - pack.builtAt < MAX_AGE_MS) return pack;
    // Unchanged upstream: keep the lines, restart the clock.
    if (pack?.lastModified) {
      const head = await fetchImpl(feed.staticGtfsUrl, {
        method: 'HEAD',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      if (head?.ok && head.headers.get('last-modified') === pack.lastModified)
        return { ...pack, builtAt: Date.now() };
    }
    await mkdir(cacheDir, { recursive: true });
    const zipFile = path.join(cacheDir, `${feed.id}.zip.part`);
    try {
      const lastModified = await download(feed, zipFile);
      const { openZip } = await loadZipTools();
      const zip = await openZip(zipFile);
      let lines;
      try {
        lines = await buildLineIndex((base, onRow) => csv(zip, base, onRow), feed);
      } finally {
        await zip.handle.close();
      }
      const next = {
        version: PACK_VERSION,
        feedId: feed.id,
        builtAt: Date.now(),
        lastModified,
        source: feed.staticGtfsUrl,
        lines,
      };
      await writeFile(`${file}.tmp`, JSON.stringify(next));
      await rename(`${file}.tmp`, file);
      console.log(
        `[transit-lines] ${feed.id}: ${Object.keys(lines).length} lines built`,
      );
      return next;
    } finally {
      await rm(zipFile, { force: true });
    }
  }

  /** The feed's pack, building it (single-flight) when missing or a day old. */
  function ensure(feed) {
    const pack = packs.get(feed.id);
    if (pack && Date.now() - pack.builtAt < MAX_AGE_MS) return pack;
    if (!building.has(feed.id)) {
      const job = build(feed)
        .then((next) => packs.set(feed.id, next))
        .catch((error) =>
          console.warn(`[transit-lines] ${feed.id}: ${error.message}`),
        )
        .finally(() => building.delete(feed.id));
      building.set(feed.id, job);
    }
    return pack || null; // an old pack keeps serving while the new one builds
  }

  /** @returns {{status: number, body: string}} */
  function answer(feed, line) {
    const pack = ensure(feed);
    if (!pack)
      return {
        status: 503,
        body: JSON.stringify({ building: true, retryInSec: 20 }),
      };
    const entry = pack.lines[line];
    return entry
      ? { status: 200, body: JSON.stringify({ line, shapes: entry.shapes }) }
      : { status: 404, body: JSON.stringify({ error: 'Unknown line', line }) };
  }

  return { answer, ensure };
}
