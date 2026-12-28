/**
 * Identity backups: the file format, the companion export command, the
 * repeater settings snapshot, and the backup-only path through the wizard.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { backupText, backupFilename } from '../public/js/backup.js';
import { CompanionClient } from '../public/js/companion.js';
import { RepeaterClient } from '../public/js/repeater.js';
import { STEP, PATHS, reachable, nearestReachable, impliedPath, STEP_BY_SLUG } from '../public/js/steps.js';

const KEY = 'ab'.repeat(64);
const DATE = new Date('2026-12-28T15:00:00Z');

test('repeater backup: key, restore commands, settings, no password', () => {
  const text = backupText({
    kind: 'repeater', role: 'room server', name: 'AUS-Hill RS', privateKey: KEY.toUpperCase(), publicKey: 'CD'.repeat(32),
    device: { manufacturer: 'Heltec V3', firmwareVersion: 'v1.19.0' }, settings: [['Radio (MHz,BW,SF,CR)', '910.525,62.5,7,5']], date: DATE,
  });
  assert.match(text, /Type: {8}Room server/);
  assert.match(text, /Board: {7}Heltec V3/);
  assert.match(text, new RegExp(`\\n${KEY}\\n`), 'key on its own line, lower case');
  assert.match(text, new RegExp(`set prv\\.key ${KEY}\\n    reboot`));
  assert.match(text, /Public key: {2}(cd){32}/);
  assert.match(text, /Radio \(MHz,BW,SF,CR\): 910\.525,62\.5,7,5/);
  assert.match(text, /admin password is not in this file/);
  assert.match(text, /KEEP THIS FILE PRIVATE/);
});

test('companion backup explains import instead of CLI commands', () => {
  const text = backupText({ kind: 'companion', name: 'Adam T096', privateKey: KEY, date: DATE });
  assert.match(text, /Type: {8}Companion/);
  assert.doesNotMatch(text, /set prv\.key/);
  assert.match(text, /private key import/);
});

test('a malformed key is refused rather than saved', () => {
  assert.throws(() => backupText({ kind: 'repeater', privateKey: 'abc' }), /unexpected format/);
  assert.throws(() => backupText({ kind: 'repeater', privateKey: undefined }), /unexpected format/);
});

test('file names are safe and dated', () => {
  assert.equal(backupFilename('AUS / Hill #2', DATE), 'AUS_Hill_2-identity-2026-12-28.txt');
  assert.equal(backupFilename('', DATE), 'meshcore-radio-identity-2026-12-28.txt');
  assert.equal(backupFilename('***', DATE), 'meshcore-radio-identity-2026-12-28.txt');
});

function fakeTransport(reply) {
  return {
    sent: [],
    frame: null,
    clearFrames() { this.frame = null; },
    async sendPayload(bytes) { this.sent.push([...bytes]); this.frame = reply; },
    takeFrame() { const f = this.frame; this.frame = null; return f; },
  };
}

test('companion export: CMD 23, RESP 14 with the 64-byte key', async () => {
  const key = Uint8Array.from({ length: 64 }, (_, i) => i);
  const t = fakeTransport(Uint8Array.from([14, ...key]));
  const hex = await new CompanionClient(t).exportPrivateKey();
  assert.deepEqual(t.sent, [[23]]);
  assert.equal(hex, [...key].map((b) => b.toString(16).padStart(2, '0')).join(''));
  assert.equal(hex.length, 128);
});

test('companion export: a build without export says so', async () => {
  const t = fakeTransport(Uint8Array.from([15]));
  await assert.rejects(new CompanionClient(t).exportPrivateKey(), /without private key export/);
});

test('repeater settings snapshot keeps what the radio answers and skips the rest', async () => {
  const replies = { 'get radio': '> 910.525,62.5,7,5', 'get tx': '> 22', 'get lat': '> 30.267', 'get lon': '??: lon' };
  const port = {
    pending: null,
    clearAll() { this.pending = null; },
    clearText() { this.pending = null; },
    async sendLine(line) { this.pending = replies[line] ?? null; },
    takeCliReply() { const r = this.pending; this.pending = null; return r; },
  };
  const rows = await new RepeaterClient(port).getSettingsSnapshot();
  assert.deepEqual(rows, [['Radio (MHz,BW,SF,CR)', '910.525,62.5,7,5'], ['Transmit power (dBm)', '22'], ['Latitude', '30.267']]);
});

test('the backup-only path: connect then back up, never the setup steps', () => {
  assert.deepEqual(PATHS.backup, [STEP.connect, STEP.backup]);
  assert.equal(STEP_BY_SLUG.backup, STEP.backup);
  assert.equal(impliedPath(STEP.backup), 'backup');
  assert.equal(reachable({}, STEP.backup), false, 'needs a connected radio');
  assert.equal(reachable({ client: {} }, STEP.backup), true);
  assert.equal(nearestReachable({ path: 'backup' }, STEP.backup), STEP.connect, 'a reload without a radio goes to connect');
});

import { parseBackup, restoreProblem, sameIdentity, kindLabel } from '../public/js/backup.js';

test('a room server backup says "Room server", not the firmware\'s room_server', () => {
  assert.match(backupText({ kind: 'repeater', role: 'room_server', privateKey: KEY, date: DATE }), /Type: {8}Room server/);
  assert.equal(kindLabel('repeater', 'room_server'), 'room server');
  assert.equal(kindLabel('companion'), 'companion');
});

test('parseBackup reads this format back, and the older repeater-only file', () => {
  const text = backupText({ kind: 'companion', name: 'UsefulTowel Desk', privateKey: KEY, publicKey: 'cd'.repeat(32), date: DATE });
  assert.deepEqual(parseBackup(text), { privateKey: KEY, publicKey: 'cd'.repeat(32), kind: 'companion', role: '', name: 'UsefulTowel Desk', settings: {} });
  const room = parseBackup(backupText({ kind: 'repeater', role: 'room_server', privateKey: KEY, date: DATE }));
  assert.equal(room.kind, 'repeater'); assert.equal(room.role, 'room_server'); assert.equal(room.name, '');
  const old = ['MeshCore repeater identity backup', 'Node: AUS-Hill', '', 'To restore, in the serial console:', `set prv.key ${KEY.toUpperCase()}`, 'reboot'].join('\n');
  assert.deepEqual(parseBackup(old), { privateKey: KEY, publicKey: '', kind: 'repeater', role: 'repeater', name: 'AUS-Hill', settings: {} });
  assert.throws(() => parseBackup('hello'), /no private key/);
});

test('restore only onto the same kind of firmware, and not onto the same identity', () => {
  const companion = { kind: 'companion', role: '', publicKey: 'cd'.repeat(32) };
  assert.equal(restoreProblem(companion, { kind: 'companion', publicKey: 'ef'.repeat(32) }), '');
  assert.match(restoreProblem(companion, { kind: 'repeater', role: 'repeater', publicKey: 'ef'.repeat(32) }), /came from a companion.*runs repeater firmware.*companion firmware first/);
  assert.match(restoreProblem({ kind: 'repeater', role: 'room_server' }, { kind: 'repeater', role: 'repeater' }), /room server/);
  assert.equal(restoreProblem(companion, { kind: 'companion', publicKey: 'CD'.repeat(32) }), '', 'same identity: settings can still be restored');
  assert.equal(sameIdentity(companion, { publicKey: 'CD'.repeat(32) }), true);
  assert.equal(sameIdentity(companion, { publicKey: 'ef'.repeat(32) }), false);
});

test('companion import: CMD 24 + the 64 bytes; disabled builds say so', async () => {
  const t = fakeTransport(Uint8Array.from([0]));
  await new CompanionClient(t).importPrivateKey(KEY);
  assert.equal(t.sent[0][0], 24);
  assert.equal(t.sent[0].length, 65);
  assert.equal(t.sent[0][1], 0xab);
  await assert.rejects(new CompanionClient(fakeTransport(Uint8Array.from([15]))).importPrivateKey(KEY), /without private key import/);
  await assert.rejects(new CompanionClient(fakeTransport(Uint8Array.from([1, 2]))).importPrivateKey(KEY), /rejected/);
});

test('repeater restore: set prv.key returns the public key it will use', async () => {
  const pub = '0c'.repeat(32);
  const replies = { [`set prv.key ${KEY}`]: `OK, reboot to apply! New pubkey: ${pub.toUpperCase()}`, ['set prv.key ' + 'cd'.repeat(64)]: 'Error, bad key' };
  const port = { pending: null, clearAll() { this.pending = null; }, clearText() { this.pending = null; }, async sendLine(l) { this.pending = replies[l] ?? null; }, takeCliReply() { const r = this.pending; this.pending = null; return r; } };
  const c = new RepeaterClient(port);
  assert.equal(await c.setPrivateKey(KEY.toUpperCase()), pub);
  await assert.rejects(c.setPrivateKey('cd'.repeat(64)), /rejected the key/);
});

import { parseSettings, settingsSummary } from '../public/js/backup.js';

test('saved settings come back out of the file, range-checked', () => {
  const companion = backupText({ kind: 'companion', privateKey: KEY, date: DATE, settings: [['Radio (MHz,BW,SF,CR)', '910.525,62.5,7,5'], ['Transmit power (dBm)', '18'], ['Location', '30.267, -97.743']] });
  assert.deepEqual(parseBackup(companion).settings, { radio: { freqMHz: 910.525, bwKHz: 62.5, sf: 7, cr: 5 }, txPowerDbm: 18, location: { lat: 30.267, lon: -97.743 } });
  const repeater = backupText({ kind: 'repeater', privateKey: KEY, date: DATE, settings: [['Radio (MHz,BW,SF,CR)', '910.5250244,62.5,7,5'], ['Transmit power (dBm)', '22'], ['Latitude', '0.0'], ['Longitude', '0.0'], ['Owner info', 'Alex|Discord @alex']] });
  const s = parseBackup(repeater).settings;
  assert.deepEqual(s.radio, { freqMHz: 910.525, bwKHz: 62.5, sf: 7, cr: 5 }, 'stored float rounded to what was set');
  assert.equal(s.location, undefined, '0,0 means no location, not a spot in the ocean');
  assert.equal(s.ownerInfo, 'Alex\nDiscord @alex');
  assert.equal(settingsSummary(s), '910.525 MHz · BW62.5 · SF7 · CR5, 22 dBm, owner info');
  assert.deepEqual(parseSettings('Settings when this was saved:\n  Radio (MHz,BW,SF,CR): 9999,62.5,7,5\n  Transmit power (dBm): 99\n'), {}, 'out-of-range values are dropped');
});
