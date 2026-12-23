import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlightSource } from './standalone.js';
import { openSkyProxy } from '../../../server/providers/aircraft/opensky.js';

const NOW = 1_800_000_000;
const row = (id, fix, lat = 32) => [
  id,
  'ELY5123',
  null,
  fix,
  fix,
  34,
  lat,
  5000,
  false,
  180,
  284,
  5,
  null,
  null,
  null,
  false,
  0,
  4,
];

function source({ opensky, lookup }) {
  const asked = [];
  const flights = createFlightSource({
    now: () => NOW * 1000,
    fetchImpl: async (url) => {
      asked.push(url);
      if (!url.includes('/lookup'))
        return Response.json({ time: NOW - 100, states: opensky });
      if (lookup instanceof Error) throw lookup;
      return Response.json({
        time: NOW,
        states: lookup,
        typeByIcao: { 738060: 'B738' },
      });
    },
  });
  return { flights, asked };
}
const find = (snapshot, id = '738060') =>
  snapshot.records.filter((record) => record.id === id);

test('a followed aircraft missing from OpenSky comes from adsb.fi', async () => {
  const { flights } = source({
    opensky: [row('abc123', NOW)],
    lookup: [row('738060', NOW - 2)],
  });
  const snapshot = await flights.getSnapshot({ trackedId: '738060' });
  assert.equal(find(snapshot).length, 1);
  assert.equal(find(snapshot)[0].typeCode, 'B738');
  assert.equal(find(snapshot, 'abc123').length, 1);
});

test('the newer fix wins and the contact is never doubled', async () => {
  for (const [fix, lat] of [
    [NOW - 2, 33],
    [NOW - 300, 32],
  ]) {
    const { flights } = source({
      opensky: [row('738060', NOW - 200)],
      lookup: [row('738060', fix, 33)],
    });
    const found = find(await flights.getSnapshot({ trackedId: '738060' }));
    assert.equal(found.length, 1);
    assert.equal(found[0].latitude, lat);
  }
});

test('no lookup without a followed aircraft, with a fresh fix or at a past time', async () => {
  const { flights, asked } = source({
    opensky: [row('738060', NOW - 5)],
    lookup: [],
  });
  await flights.getSnapshot({});
  await flights.getSnapshot({ trackedId: '738060' });
  await flights.getSnapshot({ trackedId: 'abc123', atMs: 1 });
  assert.equal(asked.filter((url) => url.includes('/lookup')).length, 0);
});

test('a failed lookup leaves the snapshot as it was', async () => {
  const { flights } = source({
    opensky: [row('abc123', NOW)],
    lookup: new Error('down'),
  });
  const snapshot = await flights.getSnapshot({ trackedId: '738060' });
  assert.deepEqual(
    snapshot.records.map((r) => r.id),
    ['abc123'],
  );
});

test('the lookup route validates, caches and reports a failure', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    if (url.endsWith('/ffffff')) return new Response('', { status: 503 });
    return Response.json({
      now: Date.now(),
      ac: [
        {
          hex: '738060',
          r: '4X-EKM',
          lat: 32,
          lon: 34,
          alt_baro: 10000,
          seen_pos: 1,
        },
      ],
    });
  });
  const routes = new Map();
  openSkyProxy().configureServer({
    middlewares: { use: (path, handler) => routes.set(path, handler) },
  });
  const ask = async (query, method = 'GET') => {
    const out = {};
    await routes.get('/api/flights/lookup')(
      { url: query, method },
      {
        writeHead: (status) => (out.status = status),
        end: (body) => (out.body = JSON.parse(body)),
      },
    );
    return out;
  };
  assert.equal((await ask('/?icao24=../mil')).status, 400);
  assert.equal((await ask('/?icao24=738060', 'POST')).status, 405);
  assert.equal(calls, 0);
  const [state] = (await ask('/?icao24=738060')).body.states;
  assert.equal(state[0], '738060');
  assert.equal(state[1], null, 'a registration is not a callsign');
  await ask('/?icao24=738060');
  assert.equal(calls, 1);
  assert.equal((await ask('/?icao24=ffffff')).status, 502);
  assert.equal((await ask('/?icao24=abcdef')).status, 502);
  assert.equal(calls, 2, 'a failure pauses further lookups');
});
