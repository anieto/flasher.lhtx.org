import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateScopeData, scopesForCounty, needsAllowFlood, ScopeDataError } from '../public/js/scopes.js';
import { regionLines } from '../public/js/repeater.js';
import { planRepeater } from '../public/js/configure.js';
import { validateConfig } from '../public/js/profile.js';

const raw = JSON.parse(readFileSync(new URL('../public/region-scopes/texas.json', import.meta.url)));
const data = validateScopeData(raw);
const fipsOf = (name) => data.counties.find((c) => c.name === name).fips;
const lines = (county, legacy = false) => regionLines(scopesForCounty(data, fipsOf(county)).carried, { legacy });

test('the shipped data covers all 254 Texas counties', () => {
  assert.equal(data.counties.length, 254);
  assert.equal(data.status, 'draft');
});

// The two examples in Comchan's README, line for line.
test('a Dallas County repeater matches the proposal example', () => {
  assert.deepEqual(lines('Dallas'), [
    'region put us', 'region put us-south', 'region put us-gc', 'region put us-tx us',
    'region put us-tx-north us-tx', 'region put us-tx-dfw us-tx-north', 'region put us-tx-dal us-tx-dfw',
    'region save',
  ]);
});

test('a Bexar County repeater matches the proposal example', () => {
  assert.deepEqual(lines('Bexar'), [
    'region put us', 'region put us-south', 'region put us-gc', 'region put us-tx us',
    'region put us-tx-central us-tx', 'region put us-tx-sat us-tx-central', 'region save',
  ]);
});

test('a rural county stops at its region', () => {
  const r = scopesForCounty(data, fipsOf('Brewster'));
  assert.equal(r.metro, null);
  assert.equal(r.local.name, 'us-tx-west');
  assert.equal(r.carried.at(-1).name, 'us-tx-west');
});

test('an edge county in another region carries both chains', () => {
  const r = scopesForCounty(data, fipsOf('Henderson'));
  assert.equal(r.crossesRegions, true);
  assert.deepEqual(r.carried.map((s) => s.name),
    ['us', 'us-south', 'us-gc', 'us-tx', 'us-tx-east', 'us-tx-north', 'us-tx-dfw', 'us-tx-dal']);
});

test('Harris County ends on Houston under East', () => {
  assert.deepEqual(lines('Harris').slice(-3), ['region put us-tx-east us-tx', 'region put us-tx-hou us-tx-east', 'region save']);
});

test('every parent is put before its children', () => {
  for (const c of data.counties) {
    const seen = new Set();
    for (const s of scopesForCounty(data, c.fips).carried) {
      if (s.parent) assert.ok(seen.has(s.parent), `${c.name}: ${s.name} before ${s.parent}`);
      seen.add(s.name);
    }
  }
});

test('firmware 1.14.x and older gets allowf after each put', () => {
  assert.equal(needsAllowFlood('v1.14.2'), true);
  assert.equal(needsAllowFlood('1.9.0'), true);
  assert.equal(needsAllowFlood('v1.15.0'), false);
  assert.equal(needsAllowFlood('v1.19.0'), false);
  assert.equal(needsAllowFlood(''), false);
  assert.deepEqual(lines('Bexar', true).slice(0, 4), ['region put us', 'region allowf us', 'region put us-south', 'region allowf us-south']);
});

test('nothing removes a region, touches * or sets a default', () => {
  for (const c of data.counties) {
    for (const l of lines(c.name, true)) assert.match(l, /^region (put|allowf|save)\b/);
  }
});

test('bad data is refused', () => {
  assert.throws(() => validateScopeData({ ...raw, scopes: [{ name: 'us-tx', parent: 'us' }] }), ScopeDataError);
  assert.throws(() => validateScopeData({ ...raw, carriedEverywhere: ['nope'] }), ScopeDataError);
  const counties = { ...raw.counties, 999: { name: 'Nowhere', region: 'mars' } };
  assert.throws(() => validateScopeData({ ...raw, counties }), ScopeDataError);
});

test('the shipped config names the scope data', () => {
  const cfg = validateConfig(JSON.parse(readFileSync(new URL('../public/config.json', import.meta.url))));
  assert.equal(cfg.regionScopes.url, '/region-scopes/texas.json');
  assert.throws(() => validateConfig({ ...JSON.parse(readFileSync(new URL('../public/config.json', import.meta.url))), regionScopes: { url: 'x' } }));
});

test('the repeater plan sends the picked chain, with allowf on old firmware', async () => {
  const calls = [];
  const client = new Proxy({}, {
    get: (_, prop) => async (...args) => {
      calls.push([prop, ...args]);
      if (prop === 'listRegions') return [];
      return undefined;
    },
  });
  const profile = validateConfig(JSON.parse(readFileSync(new URL('../public/config.json', import.meta.url))));
  const regions = scopesForCounty(data, fipsOf('Bexar')).carried;
  const steps = planRepeater(client, { name: 'AUS-Test', gps: false, device: { firmwareVersion: 'v1.14.1' }, profile, regions });
  const step = steps.find((s) => s.label === 'Set region scope');
  await step.run();
  const sent = calls.filter(([p]) => ['putRegion', 'allowRegionFlood', 'saveRegions'].includes(p)).map((c) => c.join(' ').trim());
  assert.deepEqual(sent.slice(0, 4), ['putRegion us', 'allowRegionFlood us', 'putRegion us-south', 'allowRegionFlood us-south']);
  assert.equal(sent.at(-1), 'saveRegions');
});
