import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCoord, formatLatLon, locationCommands, locationWarning, parseLatLon, roundLatLon,
} from '../public/js/location.js';

const TX = [[25.5, -107.0], [36.8, -93.2]];

test('parses what maps apps copy', () => {
  for (const s of ['30.2672, -97.7431', '30.2672,-97.7431', '30.2672 -97.7431', '  30.2672 ,  -97.7431 ']) {
    assert.deepEqual(parseLatLon(s), { lat: 30.2672, lon: -97.7431 }, s);
  }
});

test('rejects junk, out-of-range values and 0,0 with a reason', () => {
  assert.deepEqual(parseLatLon(''), { error: '' });
  assert.match(parseLatLon('Austin').error, /two numbers/);
  assert.match(parseLatLon('97.7, 30.2').error, /swapped/);
  assert.match(parseLatLon('30, 200').error, /Longitude/);
  assert.match(parseLatLon('0, 0').error, /no location/);
});

test('rounding to 3 places lands within about 100 m', () => {
  const r = roundLatLon({ lat: 30.267153, lon: -97.743061 }, 3);
  assert.deepEqual(r, { lat: 30.267, lon: -97.743 });
  assert.equal(formatLatLon(r, 3), '30.267, -97.743');
});

test('coordinates format as plain decimals the firmware can parse', () => {
  assert.equal(formatCoord(0.0000001), '0');
  assert.equal(formatCoord(-97.1), '-97.1');
  assert.ok(!/e/.test(formatCoord(1e-7)));
});

test('warns about a dropped minus sign and points outside the network', () => {
  assert.equal(locationWarning({ lat: 30.27, lon: -97.74 }, TX), '');
  assert.match(locationWarning({ lat: 30.27, lon: 97.74 }, TX), /minus sign/);
  assert.match(locationWarning({ lat: 47.6, lon: -122.3 }, TX), /outside/);
  assert.equal(locationWarning({ lat: 47.6, lon: -122.3 }, null), '');
});

test('console lines set lat, lon, then make adverts carry them', () => {
  assert.deepEqual(locationCommands({ lat: 30.267, lon: -97.743 }),
    ['set lat 30.267', 'set lon -97.743', 'set advert.loc prefs']);
});
