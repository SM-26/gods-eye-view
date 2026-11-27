import test from 'node:test';
import assert from 'node:assert/strict';
import { PbfWriter } from 'pbf';
import { decodeServiceAlerts } from './gtfsRealtimeAlerts.js';

function translated(pbf, pairs) {
  for (const [text, language] of pairs)
    pbf.writeMessage(1, (_, w) => {
      w.writeStringField(1, text);
      if (language) w.writeStringField(2, language);
    });
}

function feed(alerts) {
  const pbf = new PbfWriter();
  for (const alert of alerts)
    pbf.writeMessage(2, (_, w) => {
      w.writeStringField(1, alert.id);
      w.writeMessage(5, (__, a) => {
        for (const [start, end] of alert.periods || [])
          a.writeMessage(1, (___, r) => {
            if (start) r.writeVarintField(1, start);
            if (end) r.writeVarintField(2, end);
          });
        for (const routeId of alert.routes || [])
          a.writeMessage(5, (___, e) => e.writeStringField(2, routeId));
        if (alert.effect) a.writeVarintField(7, alert.effect);
        if (alert.url) a.writeMessage(8, (___, s) => translated(s, [[alert.url]]));
        a.writeMessage(10, (___, s) => translated(s, alert.header));
        if (alert.description)
          a.writeMessage(11, (___, s) => translated(s, alert.description));
      });
    });
  return pbf.finish();
}

test('decodes active alerts with lines, language and safe links', () => {
  const bytes = feed([
    {
      id: 'a1',
      periods: [[100, 300]],
      routes: ['L22', 'L22', 'L9'],
      effect: 4,
      url: 'https://pid.cz/mimoradnost/?uuid=x',
      header: [
        ['Detour', 'en'],
        ['Odklon', 'cs'],
      ],
      description: [['Trams are diverted', 'cs']],
    },
    { id: 'old', periods: [[1, 50]], routes: ['L1'], header: [['Gone']] },
    {
      id: 'js',
      routes: ['L2'],
      url: 'javascript:alert(1)',
      header: [['No period means always']],
    },
  ]);
  const alerts = decodeServiceAlerts(bytes, { nowS: 200, language: 'cs' });
  assert.equal(alerts.length, 2);
  assert.deepEqual(alerts[0], {
    id: 'a1',
    header: 'Odklon',
    description: 'Trams are diverted',
    url: 'https://pid.cz/mimoradnost/?uuid=x',
    effect: 'DETOUR',
    routeIds: ['L22', 'L9'],
    stopIds: [],
    start: 100,
    end: 300,
  });
  assert.equal(alerts[1].id, 'js');
  assert.equal(alerts[1].url, null);
});

test('an empty feed decodes to no alerts', () => {
  assert.deepEqual(decodeServiceAlerts(new PbfWriter().finish()), []);
});
