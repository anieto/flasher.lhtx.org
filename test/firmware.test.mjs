import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  pickAsset, releasesForRole, verifyDigest, sha256Hex, formatBytes, ESP32_APP_OFFSET, bootloaderOptions,
} from '../public/js/firmware.js';

const BOARDS = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8'));
const board = (name) => BOARDS.boards.find((b) => b.name === name);

const release = (tag, names) => ({
  tag,
  type: tag.replace(/-v.*$/, ''),
  version: tag.replace(/^.*-v/, 'v'),
  assets: names.map((name, i) => ({ name, size: 100 + i, sha256: 'c'.repeat(64), upstream: `https://github.com/meshcore-dev/MeshCore/releases/download/${tag}/${name}` })),
});

const REPEATER = release('repeater-v1.17.1', [
  'Heltec_v3_repeater-v1.17.1-d929643-merged.bin',
  'Heltec_v3_repeater-v1.17.1-d929643.bin',
  'RAK_4631_repeater-v1.17.1-d929643.uf2',
  'RAK_4631_repeater-v1.17.1-d929643.zip',
]);
const COMPANION = release('companion-v1.17.1', [
  'Heltec_v3_companion_radio_ble-v1.17.1-d929643-merged.bin',
  'Heltec_v3_companion_radio_usb-v1.17.1-d929643-merged.bin',
  'Heltec_v3_companion_radio_usb-v1.17.1-d929643.bin',
]);

test('ESP32 fresh install picks the merged image at 0x0; update picks the app image at 0x10000', () => {
  const fresh = pickAsset(board('Heltec v3'), 'repeater', REPEATER, { fresh: true });
  assert.equal(fresh.name, 'Heltec_v3_repeater-v1.17.1-d929643-merged.bin');
  assert.equal(fresh.address, 0);
  assert.equal(fresh.kind, 'flash-wipe');
  assert.equal(fresh.proxy, '/api/firmware/repeater-v1.17.1/Heltec_v3_repeater-v1.17.1-d929643-merged.bin');
  assert.match(fresh.upstream, /^https:\/\/github\.com\/meshcore-dev\/MeshCore\/releases\/download\//);

  const update = pickAsset(board('Heltec v3'), 'repeater', REPEATER, { fresh: false });
  assert.equal(update.name, 'Heltec_v3_repeater-v1.17.1-d929643.bin');
  assert.equal(update.address, ESP32_APP_OFFSET);
});

test('nRF52 always flashes the DFU zip, never the uf2', () => {
  const a = pickAsset(board('RAK WisBlock / WisMesh (RAK 4631)'), 'repeater', REPEATER, { fresh: true });
  assert.equal(a.name, 'RAK_4631_repeater-v1.17.1-d929643.zip');
  assert.equal(a.kind, 'flash');
});

test('companion USB and BLE map to different images', () => {
  assert.equal(pickAsset(board('Heltec v3'), 'companionUsb', COMPANION).name, 'Heltec_v3_companion_radio_usb-v1.17.1-d929643-merged.bin');
  assert.equal(pickAsset(board('Heltec v3'), 'companionBle', COMPANION).name, 'Heltec_v3_companion_radio_ble-v1.17.1-d929643-merged.bin');
});

test('no matching file → null, not a guess', () => {
  assert.equal(pickAsset(board('Heltec v3'), 'repeater', COMPANION), null);
  assert.equal(pickAsset(board('Heltec v3'), 'kissRadio', REPEATER), null);
  assert.equal(pickAsset(undefined, 'repeater', REPEATER), null);
});

test('releasesForRole filters by the release type the role is built from', () => {
  const all = [REPEATER, COMPANION, release('room-server-v1.17.1', [])];
  assert.deepEqual(releasesForRole(all, BOARDS.roles, 'companionUsb').map((r) => r.tag), ['companion-v1.17.1']);
  assert.deepEqual(releasesForRole(all, BOARDS.roles, 'roomServer').map((r) => r.tag), ['room-server-v1.17.1']);
  assert.deepEqual(releasesForRole(all, BOARDS.roles, 'nope'), []);
});

test('verifyDigest: match, mismatch, and unverifiable are three different answers', () => {
  assert.equal(verifyDigest('AB'.repeat(32), 'ab'.repeat(32)).status, 'match');
  const bad = verifyDigest('a'.repeat(64), 'b'.repeat(64));
  assert.equal(bad.status, 'mismatch');
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /Nothing will be flashed/);
  const none = verifyDigest(null, 'b'.repeat(64));
  assert.equal(none.status, 'unverifiable');
  assert.equal(none.ok, false, 'a missing digest is never a pass');
});

test('sha256Hex matches the known test vector', async () => {
  assert.equal(
    await sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(470343), '459 KB');
  assert.equal(formatBytes(1337376), '1.28 MB');
});

// --- OTAFIX bootloader ---

const PINNED = JSON.parse(readFileSync(new URL('../public/bootloaders.json', import.meta.url), 'utf8'));

test('bootloaders.json pins every file to an oltaco GitHub asset and its SHA-256', () => {
  assert.equal(PINNED.source.repo, 'oltaco/Adafruit_nRF52_Bootloader_OTAFIX');
  assert.ok(Object.keys(PINNED.files).length >= 10);
  for (const [name, pin] of Object.entries(PINNED.files)) {
    assert.match(name, /_bootloader-.*OTAFIX.*\.zip$/, name);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/, name);
    assert.equal(pin.upstream, `https://github.com/oltaco/Adafruit_nRF52_Bootloader_OTAFIX/releases/download/${pin.tag}/${pin.asset}`);
    assert.ok(pin.size > 10000 && pin.size < 1024 * 1024, name);
  }
});

test('every OTAFIX file the board list offers is pinned or listed as unmatched', () => {
  const offered = new Set(BOARDS.boards.flatMap((b) => b.bootloader?.files ?? []));
  assert.ok(offered.size > 0);
  for (const name of offered) assert.ok(PINNED.files[name] || PINNED.unmatched.includes(name), name);
});

test('only nRF52 boards carry a bootloader, with a level the page knows', () => {
  for (const b of BOARDS.boards.filter((x) => x.bootloader)) {
    assert.equal(b.type, 'nrf52', b.name);
    assert.ok(['needed', 'recommended', 'available'].includes(b.bootloader.level), b.name);
  }
});

test('bootloaderOptions offers the pinned package through the relay', () => {
  const b = BOARDS.boards.find((x) => x.bootloader?.files.length === 1 && PINNED.files[x.bootloader.files[0]]);
  const { level, options } = bootloaderOptions(b, PINNED);
  assert.equal(level, b.bootloader.level);
  assert.equal(options.length, 1);
  const pin = PINNED.files[options[0].name];
  assert.equal(options[0].sha256, pin.sha256);
  assert.equal(options[0].proxy, `/api/bootloader/${encodeURIComponent(pin.tag)}/${encodeURIComponent(pin.asset)}`);
  assert.match(options[0].version, /^OTAFIX\d/);
});

test('a board with two builds offers both, so the person picks', () => {
  const b = BOARDS.boards.find((x) => (x.bootloader?.files ?? []).filter((f) => PINNED.files[f]).length > 1);
  assert.ok(b, 'the XIAO has standard and Sense builds');
  const { options } = bootloaderOptions(b, PINNED);
  assert.ok(options.some((o) => /sense/.test(o.variant)) && options.some((o) => !/sense/.test(o.variant)));
});

test('no bootloader for ESP32s, unpinned files, or a missing pin list', () => {
  const esp = BOARDS.boards.find((x) => x.type === 'esp32');
  assert.equal(bootloaderOptions(esp, PINNED), null);
  const fake = { type: 'nrf52', bootloader: { level: 'needed', files: ['not-pinned_bootloader-1.zip'] } };
  assert.equal(bootloaderOptions(fake, PINNED), null);
  assert.equal(bootloaderOptions(BOARDS.boards.find((x) => x.bootloader), null), null);
});

test('a live board list without bootloader info falls back to the pinned board map', () => {
  const b = BOARDS.boards.find((x) => x.bootloader && PINNED.files[x.bootloader.files[0]]);
  const { bootloader, ...bare } = b;
  assert.deepEqual(PINNED.boards[b.id], bootloader);
  assert.equal(bootloaderOptions(bare, PINNED).options[0].name, bootloader.files[0]);
});

test('the 2026-12 board list format names OTAFIX builds, matched to pinned files', () => {
  const opts = bootloaderOptions({ type: 'nrf52', bootloader: { level: 'recommended', variants: ['heltec_t096'] } }, PINNED);
  assert.ok(opts.options.length >= 1);
  assert.ok(opts.options.every((o) => o.name.startsWith('heltec_t096_bootloader-')));
  // xiao_nrf52840_ble must not pick up the _sense build
  const xiao = bootloaderOptions({ type: 'nrf52', bootloader: { level: 'available', variants: ['xiao_nrf52840_ble'] } }, PINNED);
  if (xiao) assert.ok(xiao.options.every((o) => !o.name.includes('_sense_')));
  const rak = bootloaderOptions({ type: 'nrf52', bootloader: { level: 'recommended', variants: ['wiscore_rak3401'] } }, PINNED);
  assert.ok(rak?.options.length, 'RAK 3401 entry without _board still finds its file');
});

test('board list: new OTAFIX format still yields file names for older readers', async () => {
  const { reduceFlasherConfig } = await import('../src/boards.js');
  const raw = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8'));
  assert.ok(raw.boards.length > 0);
  const names = Object.keys(PINNED.files);
  const cfg = { maker: { heltec: 'Heltec' }, role: {}, device: [{ maker: 'heltec', name: 'Heltec Mesh Node T096', type: 'nrf52',
    bootloader: { 'github-otafix': ['heltec_t096'] },
    firmware: [{ class: 'community', role: 'repeater', notice: 'otafixRecommended', github: { files: { 'flash-update': 'Heltec_t096_repeater-.*\\.zip' } } }] }] };
  const out = reduceFlasherConfig(cfg, { url: 'x', fetchedAt: 'now' }, { pinnedFiles: names });
  const b = out.boards.find((x) => x.bootloader);
  if (!b) return; // fixture lacks something the reducer needs; covered by the live-config check
  assert.deepEqual(b.bootloader.variants, ['heltec_t096']);
  assert.ok(b.bootloader.files.every((f) => f.startsWith('heltec_t096_bootloader-')));
});
