/**
 * PowerSaving (IoTThinks' firmware, built by Mesh America): file names are
 * from release PowerSaving19-20261227-789cd95.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { sourceById, sourceReleasesApi, summarizeSourceReleases, isValidSourceAsset, isValidSourceTag } from '../public/js/sources.js';
import { pickAsset } from '../public/js/firmware.js';
import { versionAtLeast } from '../public/js/configure.js';
import { needsAllowFlood } from '../public/js/scopes.js';
import { meshcoreVersion, powerSavingBase, versionFromReply } from '../public/js/version.js';

const BOARDS = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8')).boards;
const source = sourceById('powersaving');
const TAG = 'PowerSaving19-20261227-789cd95';
const V = 'PowerSaving19.1227';
const NAMES = [
  `Heltec_t096_repeater-${V}.uf2`, `Heltec_t096_repeater-${V}.zip`, `Heltec_t096_companion_radio_ble-${V}.zip`,
  `Heltec_v3_repeater-${V}-freshInstall-merged.bin`, `Heltec_v3_repeater-${V}-upgrade.bin`,
  `RAK_4631_repeater-${V}.zip`, 'LICENSE-MeshCore.txt', `Heltec_v2_repeater-${V}-upgrade.bin`,
];
const release = (tag = TAG, names = NAMES) => ({
  tag_name: tag, published_at: '2026-12-28T20:30:21Z', html_url: 'https://example/', body: 'notes',
  assets: names.map((name) => ({ name, size: 1, digest: `sha256:${'a'.repeat(64)}`, updated_at: '2026-12-28T20:30:00Z' })),
});
const board = (id) => BOARDS.find((b) => b.id === id);

test('a release becomes one entry with its version and MeshCore base', () => {
  const [r, ...rest] = summarizeSourceReleases(source, [release()]);
  assert.equal(rest.length, 0);
  assert.equal(r.version, '19.1227');
  assert.equal(r.baseVersion, 'v1.19.0');
  assert.equal(r.tag, TAG);
  assert.ok(!r.assets.some((a) => /uf2|txt|Heltec_v2/.test(a.name)), 'only files Lasso can flash on listed boards');
});

test('the right file is picked per board and install type', () => {
  const [r] = summarizeSourceReleases(source, [release()]);
  const pick = (id, fresh) => pickAsset(board(id), 'repeater', r, { fresh, source });
  assert.equal(pick('heltec-v3', true).name, `Heltec_v3_repeater-${V}-freshInstall-merged.bin`);
  assert.equal(pick('heltec-v3', true).address, 0);
  assert.equal(pick('heltec-v3', false).name, `Heltec_v3_repeater-${V}-upgrade.bin`);
  assert.equal(pick('heltec-v3', false).address, 0x10000);
  assert.equal(pick('heltec-mesh-node-t096', true).name, `Heltec_t096_repeater-${V}.zip`);
  assert.equal(pick('rak-wisblock-wismesh-rak-4631', true).name, `RAK_4631_repeater-${V}.zip`);
  assert.match(pick('heltec-v3', true).proxy, /\/source-firmware\/powersaving\//);
});

test('the relay refuses other tags and files', () => {
  assert.ok(isValidSourceTag(source, TAG));
  for (const t of ['PowerSaving19', 'v1.19.0', `${TAG}/../x`]) assert.ok(!isValidSourceTag(source, t), t);
  for (const n of [`Heltec_v3_repeater-${V}.uf2`, `heltec_v4_repeater-${V}-upgrade.bin`, 'catalog.json']) assert.ok(!isValidSourceAsset(source, n), n);
});

test('the list request is kept small', () => {
  assert.match(sourceReleasesApi(source), /per_page=3$/);
  assert.match(sourceReleasesApi(sourceById('observer')), /per_page=12$/);
});

test('version checks use the MeshCore release underneath, not the PowerSaving number', () => {
  assert.equal(versionFromReply('PowerSaving19.1227 (Build: 27-Dec-2026)'), V);
  assert.equal(versionFromReply('v1.19.0 (Build: 3 Dec 2026)'), 'v1.19.0');
  assert.equal(versionFromReply(''), '');
  assert.equal(powerSavingBase('PowerSaving18.1030'), 'v1.18.0');
  assert.equal(powerSavingBase('PowerSaving25.0101'), null, 'an unchecked series claims nothing');
  assert.equal(meshcoreVersion('PowerSaving25.0101'), 'v1.19.0');
  assert.equal(meshcoreVersion('v1.17.1'), 'v1.17.1');
  assert.equal(versionAtLeast('PowerSaving17.0901', '1.18.0'), false, '17 is not MeshCore 17');
  assert.equal(versionAtLeast(V, '1.14.0'), true);
  assert.equal(needsAllowFlood(V), false);
  assert.equal(needsAllowFlood('PowerSaving14.0101'), true);
});
