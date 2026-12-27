import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  SOURCES, sourceById, sourcesFor, sourceFiles, isValidSourceTag, isValidSourceAsset,
  sourceAssetUrl, summarizeSourceReleases, sourceListKey,
} from '../public/js/sources.js';
import { pickAsset } from '../public/js/firmware.js';
import { ROLES } from '../src/boards.js';

const BOARDS = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8'));
const mishmesh = sourceById('mishmesh');

// The real asset list of mishmesh-v1.7.0.
const V170 = [
  'GAT562_30S_Mesh_Kit_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'GAT562_30S_Mesh_Kit_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
  'GAT562_30S_Mesh_Kit_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'GAT562_30S_Mesh_Kit_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
  'WioTrackerL1Eink_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'WioTrackerL1Eink_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
  'WioTrackerL1Eink_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'WioTrackerL1Eink_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
  'WioTrackerL1_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'WioTrackerL1_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
  'WioTrackerL1_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.uf2',
  'WioTrackerL1_companion_radio_usb_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip',
];
const HEX = 'a'.repeat(64);
const apiRelease = (over = {}) => ({
  tag_name: 'mishmesh-v1.7.0',
  draft: false,
  prerelease: false,
  published_at: '2026-11-12T12:11:04Z',
  html_url: 'https://github.com/burakcan/MeshCore-mishmesh/releases/tag/mishmesh-v1.7.0',
  body: 'notes',
  assets: V170.map((name) => ({ name, size: 300000, digest: `sha256:${HEX}` })),
  ...over,
});

test('every source names real boards, real roles and sound patterns', () => {
  const ids = new Set(BOARDS.boards.map((b) => b.id));
  const seen = new Set();
  for (const s of SOURCES) {
    assert.ok(!seen.has(s.id), `duplicate source ${s.id}`);
    seen.add(s.id);
    assert.match(s.repo, /^[\w.-]+\/[\w.-]+$/);
    for (const [boardId, roles] of Object.entries(s.boards)) {
      const board = BOARDS.boards.find((b) => b.id === boardId);
      assert.ok(ids.has(boardId), `${s.id}: unknown board ${boardId}`);
      for (const [role, files] of Object.entries(roles)) {
        assert.ok(ROLES[role], `${s.id}: unknown role ${role}`);
        const kinds = board.type === 'esp32' ? ['flash-wipe', 'flash-update'] : ['flash'];
        for (const k of kinds) assert.ok(files[k], `${s.id} ${boardId} ${role}: missing ${k}`);
        for (const p of Object.values(files)) new RegExp(p);
      }
    }
  }
});

test('mishmesh is offered only for its boards and companion roles', () => {
  assert.deepEqual(sourcesFor('seeed-studio-wio-tracker-l1-pro', 'companionBle').map((s) => s.id), ['mishmesh']);
  assert.deepEqual(sourcesFor('seeed-studio-wio-tracker-l1-pro', 'repeater'), []);
  assert.deepEqual(sourcesFor('heltec-v4', 'companionBle'), []);
});

test('every mishmesh board and role matches exactly one .zip in v1.7.0', () => {
  for (const [boardId, roles] of Object.entries(mishmesh.boards)) {
    for (const role of Object.keys(roles)) {
      const re = new RegExp(sourceFiles(mishmesh, boardId, role).flash);
      const hits = V170.filter((n) => re.test(n));
      assert.equal(hits.length, 1, `${boardId} ${role}: ${hits.join(', ')}`);
      assert.match(hits[0], /\.zip$/);
    }
  }
  // WioTrackerL1 must not also match the WioTrackerL1Eink files.
  const l1 = new RegExp(sourceFiles(mishmesh, 'seeed-studio-wio-tracker-l1-pro', 'companionBle').flash);
  assert.ok(!V170.filter((n) => n.startsWith('WioTrackerL1Eink')).some((n) => l1.test(n)));
});

test('the relay allowlist: tags and assets', () => {
  assert.ok(isValidSourceTag(mishmesh, 'mishmesh-v1.7.0'));
  assert.ok(!isValidSourceTag(mishmesh, 'companion-v1.19.0'));
  assert.ok(!isValidSourceTag(mishmesh, 'mishmesh-v1.7.0/../x'));
  assert.ok(isValidSourceAsset(mishmesh, V170[1]));
  assert.ok(!isValidSourceAsset(mishmesh, V170[0]), '.uf2 is never fetched');
  assert.ok(!isValidSourceAsset(mishmesh, 'Heltec_v4_companion_radio_ble-v1.19.0-abc-merged.bin'));
  assert.ok(!isValidSourceAsset(mishmesh, '../WioTrackerL1_companion_radio_ble_mishmesh_x.zip'));
  assert.equal(
    sourceAssetUrl(mishmesh, 'mishmesh-v1.7.0', V170[1]),
    `https://github.com/burakcan/MeshCore-mishmesh/releases/download/mishmesh-v1.7.0/${V170[1]}`,
  );
  assert.throws(() => sourceAssetUrl(mishmesh, 'companion-v1.19.0', V170[1]));
  assert.equal(sourceListKey(mishmesh), 'releases:mishmesh');
});

test('summarizing releases keeps only installable, published builds', () => {
  const out = summarizeSourceReleases(mishmesh, [
    apiRelease(),
    apiRelease({ tag_name: 'mishmesh-v1.8.0', prerelease: true, published_at: '2026-12-01T00:00:00Z' }),
    apiRelease({ tag_name: 'mishmesh-v1.6.9', draft: true }),
    apiRelease({ tag_name: 'something-else' }),
    apiRelease({ tag_name: 'mishmesh-v1.6.1', published_at: '2026-10-12T12:30:00Z', assets: [{ name: 'README.txt' }] }),
  ]);
  assert.equal(out.length, 1);
  const [r] = out;
  assert.equal(r.source, 'mishmesh');
  assert.equal(r.version, 'v1.7.0');
  assert.equal(r.baseVersion, 'v1.18.0');
  assert.equal(r.assets.length, 6, 'zips only');
  assert.equal(r.assets[0].sha256, HEX);
});

test('pickAsset uses the source patterns and its own relay route', () => {
  const [release] = summarizeSourceReleases(mishmesh, [apiRelease()]);
  const board = BOARDS.boards.find((b) => b.id === 'seeed-studio-wio-tracker-l1-pro');
  const asset = pickAsset(board, 'companionBle', release, { source: mishmesh });
  assert.equal(asset.kind, 'flash');
  assert.equal(asset.name, 'WioTrackerL1_companion_radio_ble_mishmesh_mm-v1.7.0_mc-v1.18.0-1809e67.zip');
  assert.equal(asset.sha256, HEX);
  assert.ok(asset.proxy.startsWith('/api/source-firmware/mishmesh/mishmesh-v1.7.0/'));
  assert.ok(asset.proxy.endsWith(`?sha256=${HEX}`));
});
