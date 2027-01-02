/**
 * agessaman's MQTT Observer firmware: telling it apart from stock MeshCore,
 * the Wi-Fi / region code / broker commands, choosing a broker slot, and the
 * release list built from one rebuilt-in-place tag. Reply strings are
 * verbatim from CommonCLI_Observer.cpp (observer-firmware branch).
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { RepeaterClient } from '../public/js/repeater.js';
import { chooseBrokerSlot, observerSteps, runPlan } from '../public/js/configure.js';
import { sourceById, sourcesFor, summarizeSourceReleases, ALL_SOURCES, isValidSourceAsset } from '../public/js/sources.js';
import { pickAsset } from '../public/js/firmware.js';
import { readFileSync } from 'node:fs';

const BOARDS = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8'));

function fakePort(replies) {
  return {
    sent: [],
    pending: null,
    clearAll() { this.pending = null; },
    clearText() { this.pending = null; },
    async sendLine(line) {
      this.sent.push(line);
      const r = replies[line];
      this.pending = typeof r === 'function' ? r() : r ?? null;
    },
    takeCliReply() { const r = this.pending; this.pending = null; return r; },
  };
}

test('an observer answers get mqtt.iata; stock MeshCore does not', async () => {
  const obs = new RepeaterClient(fakePort({ 'get mqtt.iata': '> AUS' }));
  assert.equal(await obs.getObserverIata(), 'AUS');
  const unset = new RepeaterClient(fakePort({ 'get mqtt.iata': '> not set' }));
  assert.equal(await unset.getObserverIata(), 'not set');
  const stock = new RepeaterClient(fakePort({ 'get mqtt.iata': '??: mqtt.iata' }));
  assert.equal(await stock.getObserverIata(), null);
  const silent = new RepeaterClient(fakePort({}));
  assert.equal(await silent.getObserverIata({ timeout: 50 }), null);
});

test('Wi-Fi, region and slot commands are the exact strings the firmware parses', async () => {
  const port = fakePort({
    'set wifi.ssid Casa Mesh 2G': 'OK',
    'set wifi.pwd hunter2 with spaces': 'OK',
    'set mqtt.iata AUS': 'OK',
    'get mqtt3.preset': '> none',
    'set mqtt3.preset meshtexas': 'OK - slot 3 preset: meshtexas',
  });
  const c = new RepeaterClient(port);
  await c.setWifiSsid('Casa Mesh 2G');
  await c.setWifiPassword('hunter2 with spaces');
  await c.setMqttIata('aus');
  assert.equal(await c.getMqttSlotPreset(3), 'none');
  assert.match(await c.setMqttSlotPreset(3, 'meshtexas'), /slot 3 preset: meshtexas/);
  assert.deepEqual(port.sent, [
    'set wifi.ssid Casa Mesh 2G', 'set wifi.pwd hunter2 with spaces', 'set mqtt.iata AUS',
    'get mqtt3.preset', 'set mqtt3.preset meshtexas',
  ]);
});

test('bad Wi-Fi values are refused before anything is sent, and errors never carry the password', async () => {
  const port = fakePort({ 'set wifi.pwd s3cret-pass': 'Error: could not save prefs (s3cret-pass)' });
  const c = new RepeaterClient(port);
  await assert.rejects(c.setWifiSsid('x'.repeat(32)), /31/);
  await assert.rejects(c.setWifiPassword('a\nb'), /one line/);
  await assert.rejects(c.setMqttIata('AUST'), /three/);
  assert.deepEqual(port.sent, []);
  await assert.rejects(c.setWifiPassword('s3cret-pass'), (err) => !err.message.includes('s3cret-pass'));
});

test('choosing a broker slot', () => {
  const fresh = ['analyzer-us', 'analyzer-eu', 'none', 'none', 'none', 'none'];
  assert.deepEqual(chooseBrokerSlot(fresh, 'meshtexas'), { slot: 3, reuse: false, replaces: '' });
  assert.deepEqual(chooseBrokerSlot(fresh, 'meshtexas', '2'), { slot: 2, reuse: false, replaces: 'analyzer-eu' });
  assert.deepEqual(chooseBrokerSlot(['analyzer-us', 'meshtexas', '', '', '', ''], 'meshtexas', '2'), { slot: 2, reuse: true });
  assert.deepEqual(chooseBrokerSlot(['a', 'b', 'c', 'd', 'e', ''], 'meshtexas'), { slot: 6, reuse: false, replaces: '' });
  assert.throws(() => chooseBrokerSlot(['a', 'b', 'c', 'd', 'e', 'f'], 'meshtexas'), /all broker slots/);
});

function scripted(presets, setReply = 'OK - slot 3 preset: meshtexas') {
  const replies = { 'set mqtt.iata HOU': 'OK', 'set wifi.ssid Home': 'OK', 'set wifi.pwd pw12345678': 'OK' };
  presets.forEach((p, i) => { replies[`get mqtt${i + 1}.preset`] = `> ${p}`; });
  for (let n = 1; n <= 6; n++) replies[`set mqtt${n}.preset meshtexas`] = setReply.replace('3', String(n));
  return fakePort(replies);
}

test('observer steps: fresh install, Wi-Fi typed, first free slot', async () => {
  const port = scripted(['analyzer-us', 'analyzer-eu', 'none', 'none', 'none', 'none']);
  const steps = observerSteps(new RepeaterClient(port), {
    ssid: 'Home', password: 'pw12345678', iata: 'hou', preset: 'meshtexas', networkName: 'MeshTexas',
  });
  const results = await runPlan(steps, () => {});
  assert.deepEqual(results.map((r) => r.status), ['done', 'done', 'done']);
  assert.equal(results[0].detail, 'Home, password saved');
  assert.ok(!results.some((r) => r.detail.includes('pw12345678')));
  assert.equal(results[2].detail, 'slot 3');
  assert.ok(port.sent.includes('set mqtt3.preset meshtexas'));
});

test('observer steps: no Wi-Fi typed keeps the current one; an existing slot is reused', async () => {
  const port = scripted(['analyzer-us', 'meshtexas', 'none', 'none', 'none', 'none']);
  const steps = observerSteps(new RepeaterClient(port), { iata: 'HOU', preset: 'meshtexas', networkName: 'MeshTexas' });
  assert.deepEqual(steps.map((s) => s.label), ['Set observer region code', 'Connect to the MeshTexas broker']);
  const results = await runPlan(steps, () => {});
  assert.equal(results[1].detail, 'already set up in slot 2');
  assert.ok(!port.sent.some((l) => l.startsWith('set wifi') || l.startsWith('set mqtt2.preset')));
});

test('observer steps: a slot over the board limit is reported, not silently accepted', async () => {
  const port = scripted(
    ['analyzer-us', 'analyzer-eu', 'none', 'none', 'none', 'none'],
    "OK - slot 3 preset: meshtexas (won't connect: 2-slot limit on this hardware)",
  );
  const results = await runPlan(observerSteps(new RepeaterClient(port), { iata: 'HOU', preset: 'meshtexas' }), () => {});
  assert.equal(results[1].status, 'skipped');
  assert.match(results[1].detail, /2-slot limit/);
  assert.match(results[1].detail, /replace slot 2/);
});

// --- the source entry ------------------------------------------------------

const OBS_NAMES = [
  'Heltec_v3_repeater_observer_mqtt-v1.19.0.2-b76895b-merged.bin',
  'Heltec_v3_repeater_observer_mqtt-v1.19.0.2-b76895b.bin',
  'Heltec_v3_repeater_observer_mqtt-v1.19.0.3-70078b0-merged.bin',
  'Heltec_v3_repeater_observer_mqtt-v1.19.0.3-70078b0.bin',
  'heltec_v4_repeater_observer_mqtt-v1.19.0.3-70078b0-merged.bin',
  'heltec_v4_repeater_observer_mqtt-v1.19.0.3-70078b0.bin',
  'heltec_v4_r8_tft_repeater_observer_mqtt-v1.19.0.3-70078b0-merged.bin',
  'heltec_v4_r8_tft_repeater_observer_mqtt-v1.19.0.3-70078b0.bin',
  'Heltec_v3_companion_observer_web-v1.19.0-alpha-2301d2e61-merged.bin',
];
const OBS_RELEASE = {
  tag_name: 'observer-mqtt-latest',
  draft: false,
  prerelease: true,
  published_at: '2026-06-09T01:51:38Z',
  body: 'notes',
  assets: OBS_NAMES.map((name) => ({ name, size: 1500000, digest: `sha256:${'b'.repeat(64)}`, updated_at: name.includes('1.19.0.3') ? '2026-12-22T10:00:00Z' : '2026-12-07T10:00:00Z' })),
};

test('the observer source lists one entry per version in its single tag, newest first', () => {
  const obs = sourceById('observer');
  const list = summarizeSourceReleases(obs, [OBS_RELEASE, { ...OBS_RELEASE, tag_name: 'observer-mqtt-beta-latest' }]);
  assert.deepEqual(list.map((r) => r.id), ['observer-mqtt-latest@v1.19.0.3', 'observer-mqtt-latest@v1.19.0.2']);
  assert.equal(list[0].baseVersion, 'v1.19.0');
  assert.equal(list[0].publishedAt, '2026-12-22T10:00:00Z', 'the files date a version, not the old tag');
  assert.equal(list[1].publishedAt, '2026-12-07T10:00:00Z');
  assert.ok(!isValidSourceAsset(obs, 'Heltec_v3_companion_observer_web-v1.19.0-alpha-2301d2e61-merged.bin'));
});

test('observer files: fresh = merged image at 0x0, update = app at 0x10000, and V4 never picks the R8 TFT build', () => {
  const obs = sourceById('observer');
  const [newest] = summarizeSourceReleases(obs, [OBS_RELEASE]);
  const v3 = BOARDS.boards.find((b) => b.id === 'heltec-v3');
  const v4 = BOARDS.boards.find((b) => b.id === 'heltec-v4');
  const fresh = pickAsset(v3, 'repeater', newest, { fresh: true, source: obs });
  assert.equal(fresh.name, 'Heltec_v3_repeater_observer_mqtt-v1.19.0.3-70078b0-merged.bin');
  assert.equal(fresh.address, 0);
  const update = pickAsset(v3, 'repeater', newest, { fresh: false, source: obs });
  assert.equal(update.name, 'Heltec_v3_repeater_observer_mqtt-v1.19.0.3-70078b0.bin');
  assert.equal(update.address, 0x10000);
  assert.equal(pickAsset(v4, 'repeater', newest, { source: obs }).name, 'heltec_v4_repeater_observer_mqtt-v1.19.0.3-70078b0-merged.bin');
  assert.deepEqual(sourcesFor('heltec-v3', 'repeater').map((s) => s.id), ['observer', 'powersaving']);
  assert.ok(!sourcesFor('heltec-v3', 'companionBle').some((s) => s.id === 'observer'), 'observer is for repeaters and room servers');
});

test('a disabled source (Cairn) is never offered or relayed, but stays well-formed', () => {
  const cairn = ALL_SOURCES.find((s) => s.id === 'cairn');
  assert.equal(cairn.enabled, false);
  assert.equal(sourceById('cairn'), null);
  assert.ok(!sourcesFor('heltec-v4', 'companionBle').some((s) => s.id === 'cairn'));
  // Its patterns match the real Cairn 142 names exactly once per kind.
  const names = [
    'MeshCore-HeltecV4-Cairn142-2026-12-11-ble-full.bin', 'MeshCore-HeltecV4-Cairn142-2026-12-11-ble-update.bin',
    'MeshCore-HeltecV4R8-Cairn142-2026-12-11-ble-full.bin', 'MeshCore-HeltecV4ExpKit-Cairn142-2026-12-11-ble-full.bin',
  ];
  const files = cairn.boards['heltec-v4'].companionBle;
  assert.deepEqual(names.filter((n) => new RegExp(files['flash-wipe']).test(n)), ['MeshCore-HeltecV4-Cairn142-2026-12-11-ble-full.bin']);
  assert.deepEqual(names.filter((n) => new RegExp(files['flash-update']).test(n)), ['MeshCore-HeltecV4-Cairn142-2026-12-11-ble-update.bin']);
});

test('an unchanged region code is not sent again (it would drop every broker connection)', async () => {
  const port = scripted(['analyzer-us', 'analyzer-eu', 'meshtexas', 'none', 'none', 'none']);
  const results = await runPlan(observerSteps(new RepeaterClient(port), { iata: 'SAT', currentIata: 'SAT', preset: 'meshtexas' }), () => {});
  assert.equal(results[0].detail, 'SAT, already set');
  assert.ok(!port.sent.some((l) => l.startsWith('set mqtt.iata')));
  assert.equal(results[1].detail, 'already set up in slot 3');
});
