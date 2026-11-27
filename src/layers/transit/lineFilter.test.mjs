import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLineFilter,
  normalizeTransitLine,
  transitLineShown,
} from './lineFilter.js';

const feed = { routeLabel: (id) => id.replace(/^L/, '') };
function fixture() {
  const calls = { visibility: 0, panel: 0 };
  const state = {
    _line: null,
    _selectedKey: 'a',
    _activeFeeds: new Map([['pid', feed]]),
    _vehicles: new Map([
      ['a', { feedId: 'pid', record: { routeId: 'L22' } }],
      ['b', { feedId: 'pid', record: { routeId: 'L9' } }],
    ]),
    _panel: { invalidate: () => (calls.panel += 1) },
  };
  const parts = {
    rendering: { requestVisibility: () => (calls.visibility += 1) },
  };
  return { state, calls, filter: createLineFilter({ state, parts }) };
}

test('normalizeTransitLine keeps link-safe line text only', () => {
  assert.equal(normalizeTransitLine(' 22 '), '22');
  assert.equal(normalizeTransitLine('X9'), 'x9');
  assert.equal(normalizeTransitLine('a_b'), null);
  assert.equal(normalizeTransitLine('1.2'), null);
  assert.equal(normalizeTransitLine(null), null);
});

test('a line filter shows only that line and repaints', () => {
  const { state, calls, filter } = fixture();
  const [a, b] = state._vehicles.values();
  assert.ok(transitLineShown(state, a) && transitLineShown(state, b));
  filter.setParams({ line: '22' });
  assert.ok(transitLineShown(state, a));
  assert.ok(!transitLineShown(state, b));
  assert.deepEqual(filter.getParams(), { line: '22' });
  assert.equal(calls.visibility, 1);
  filter.setParams({ line: null });
  assert.ok(transitLineShown(state, b));
  filter.setParams({}); // no line key: unchanged
  assert.equal(calls.visibility, 2);
});

test('the chip offers the selected line, then clears it', () => {
  const { state, filter } = fixture();
  let [chip] = filter.getRowControls().chips;
  assert.deepEqual(chip.params, { line: '22' });
  assert.equal(chip.active, false);
  filter.setParams(chip.params);
  [chip] = filter.getRowControls().chips;
  assert.equal(chip.active, true);
  assert.deepEqual(chip.params, { line: null });
  state._selectedKey = null;
  filter.setParams({ line: null });
  assert.deepEqual(filter.getRowControls().chips, []);
});
