import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLineIndex } from './transitLines.js';

const files = {
  'routes.txt': [{ route_id: 'L22' }, { route_id: 'L991' }],
  'trips.txt': [
    { route_id: 'L22', shape_id: 's1' },
    { route_id: 'L22', shape_id: 's1' },
    { route_id: 'L22', shape_id: 's2' },
    { route_id: 'L22', shape_id: 's3' },
    { route_id: 'L991', shape_id: 'm' },
    { route_id: 'L5', shape_id: 'orphan' },
  ],
  'shapes.txt': [
    // out of order on purpose: sequence decides
    { shape_id: 's1', shape_pt_sequence: '2', shape_pt_lat: '50.1', shape_pt_lon: '14.4' },
    { shape_id: 's1', shape_pt_sequence: '1', shape_pt_lat: '50.000001', shape_pt_lon: '14.3' },
    { shape_id: 's2', shape_pt_sequence: '1', shape_pt_lat: '50', shape_pt_lon: '14.3' },
    { shape_id: 's2', shape_pt_sequence: '2', shape_pt_lat: '50.1', shape_pt_lon: '14.4' },
    { shape_id: 's3', shape_pt_sequence: '1', shape_pt_lat: '50', shape_pt_lon: '14.3' },
    { shape_id: 'm', shape_pt_sequence: '1', shape_pt_lat: '50.08', shape_pt_lon: '14.42' },
    { shape_id: 'm', shape_pt_sequence: '2', shape_pt_lat: '50.09', shape_pt_lon: '14.43' },
    { shape_id: 'orphan', shape_pt_sequence: '1', shape_pt_lat: '1', shape_pt_lon: '1' },
  ],
};
const rows = async (base, onRow) => files[base].forEach(onRow);
const feed = { routeLabel: (id) => (id === 'L991' ? 'A' : id.slice(1)) };

test('shapes are grouped by rider line, ordered, rounded and deduplicated', async () => {
  const lines = await buildLineIndex(rows, feed);
  assert.deepEqual(Object.keys(lines).sort(), ['22', 'a']);
  // s1 and s2 are the same path once rounded; s3 has one point and is dropped.
  assert.deepEqual(lines['22'].shapes, [[50, 14.3, 50.1, 14.4]]);
  assert.deepEqual(lines.a.shapes, [[50.08, 14.42, 50.09, 14.43]]);
});
