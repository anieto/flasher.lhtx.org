/**
 * The repeater CLI is plain text, so the exact strings matter and the reply
 * handling has to know what real firmware says. Reply strings below are
 * verbatim from CommonCLI.cpp.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { RepeaterClient } from '../public/js/repeater.js';

/** Fake MeshPort: scripted replies keyed by the exact command line. */
function fakePort(replies) {
  return {
    sent: [],
    cleared: 0,
    pending: null,
    clearAll() { this.cleared++; this.pending = null; },
    clearText() { this.pending = null; },
    async sendLine(line) {
      this.sent.push(line);
      this.pending = replies[line] ?? null; // null → no reply → timeout
    },
    takeCliReply() { const r = this.pending; this.pending = null; return r; },
  };
}

test('sends the exact CLI strings the firmware parses', async () => {
  const port = fakePort({
    'set name ATX-Hill': 'OK',
    'set radio 910.525,62.5,7,5': 'OK - reboot to apply',
    'set tx 22': 'OK',
    'set path.hash.mode 1': 'OK',
    'set flood.advert.interval 12': 'OK',
    'set advert.interval 60': 'OK',
    'gps on': 'ok',
    'gps advert share': 'ok',
    'time 1800000000': 'OK - clock set: 12:00 - 15/1/2027 UTC',
  });
  const c = new RepeaterClient(port);
  await c.setName('ATX-Hill');
  await c.setRadio({ freqMHz: 910.525, bwKHz: 62.5, sf: 7, cr: 5 });
  await c.setTxPower(22);
  await c.setPathHashMode(1);
  await c.setFloodAdvertInterval(12);
  await c.setZeroHopAdvertInterval(60);
  await c.setGps(true);
  await c.setAdvertLocationPolicy('share');
  await c.setTime(1800000000);
  assert.deepEqual(port.sent, [
    'set name ATX-Hill',
    'set radio 910.525,62.5,7,5',
    'set tx 22',
    'set path.hash.mode 1',
    'set flood.advert.interval 12',
    'set advert.interval 60',
    'gps on',
    'gps advert share',
    'time 1800000000',
  ]);
});

test('every OK-shaped reply the firmware emits counts as success', async () => {
  for (const reply of ['OK', 'ok', 'OK - reboot to apply', '(OK - stats reset)', 'OK - Advert sent']) {
    const c = new RepeaterClient(fakePort({ 'set tx 22': reply }));
    await assert.doesNotReject(() => c.setTxPower(22), `"${reply}" should be success`);
  }
});

test('every error shape the firmware emits is a thrown, labelled failure', async () => {
  const cases = [
    ['Error, bad chars', /Set node name: Error, bad chars/],
    ['(ERR: clock cannot go backwards)', /clock cannot go backwards/],
    ['Unknown command', /Unknown command/],
    ['Error, invalid radio params', /invalid radio params/],
    ['ERR: bad pubkey', /bad pubkey/],
  ];
  for (const [reply, expected] of cases) {
    const c = new RepeaterClient(fakePort({ 'set name x': reply }));
    await assert.rejects(() => c.setName('x'), expected, `"${reply}" should fail`);
  }
});

test('a board without GPS support is reported in plain words', async () => {
  for (const reply of ['gps toggle not found', 'Unknown command']) {
    const c = new RepeaterClient(fakePort({ 'gps on': reply }));
    await assert.rejects(() => c.setGps(true), /this board has no GPS receiver/);
  }
});

test('getRole insists on the "> value" shape so garbage is not accepted as a role', async () => {
  assert.equal(await new RepeaterClient(fakePort({ 'get role': '> repeater' })).getRole(), 'repeater');
  assert.equal(await new RepeaterClient(fakePort({ 'get role': '> room' })).getRole(), 'room');
  await assert.rejects(
    () => new RepeaterClient(fakePort({ 'get role': 'Unknown command' })).getRole(),
    /unexpected reply to "get role"/,
  );
});

test('flushLine tolerates silence and clears buffers before every command', async () => {
  const port = fakePort({}); // nothing answers
  const c = new RepeaterClient(port);
  await assert.doesNotReject(() => c.flushLine());
  assert.deepEqual(port.sent, [''], 'sends an empty line');
  assert.ok(port.cleared >= 1, 'buffers cleared so stale probe bytes cannot be misread');
});

test('a command that gets no reply times out with the command named', async () => {
  const c = new RepeaterClient(fakePort({}));
  await assert.rejects(() => c.send('set tx 22', { timeout: 60 }), /did not answer "set tx 22"/);
});

// ---- Admin password ---------------------------------------------------------
import { adminPasswordProblem, RepeaterClient as PwClient } from '../public/js/repeater.js';

test('admin password limits match the firmware', () => {
  assert.equal(adminPasswordProblem('s3cret-Repeat'), '');
  assert.equal(adminPasswordProblem('123456789012345'), '');
  assert.notEqual(adminPasswordProblem('1234567890123456'), '');
  assert.notEqual(adminPasswordProblem(''), '');
  assert.notEqual(adminPasswordProblem('password'), '');
  assert.notEqual(adminPasswordProblem(' padded'), '');
  assert.notEqual(adminPasswordProblem('two\nlines'), '');
});

function pwClient(reply) {
  const c = Object.create(PwClient.prototype);
  c.sent = [];
  c.send = async (cmd) => { c.sent.push(cmd); return typeof reply === 'function' ? reply(cmd) : reply; };
  return c;
}

test('setAdminPassword sends `password` and accepts the echo', async () => {
  const c = pwClient((cmd) => `password now: ${cmd.slice(9)}`);
  await c.setAdminPassword('hunter2-ok');
  assert.deepEqual(c.sent, ['password hunter2-ok']);
});

test('setAdminPassword errors never contain the password', async () => {
  for (const reply of ['Error, must differ from guest and ro passwords', 'Unknown command', 'password now: else']) {
    const c = pwClient(reply);
    await assert.rejects(c.setAdminPassword('Zq9-secret'), (err) => {
      assert.ok(!err.message.includes('Zq9-secret'), err.message);
      return true;
    });
  }
});

import { planRepeater as planR } from '../public/js/configure.js';
import { validateConfig as vc } from '../public/js/profile.js';
import { readFileSync as rf } from 'node:fs';

test('the plan changes the password only when one is given, and never reports it', async () => {
  const profile = vc(JSON.parse(rf(new URL('../public/config.json', import.meta.url))));
  const client = { setAdminPassword: async () => {} };
  const without = planR(client, { name: 'AUS-Test', gps: false, device: {}, profile });
  assert.ok(!without.some((s) => s.label === 'Change admin password'));
  const steps = planR(client, { name: 'AUS-Test', gps: false, device: {}, profile, adminPassword: 'Zq9-secret' });
  const step = steps.find((s) => s.label === 'Change admin password');
  const detail = await step.run();
  assert.ok(!detail.includes('Zq9-secret'));
});

test('reads the current name and board, and copes when either is missing', async () => {
  const port = fakePort({ 'get name': '> AUS-Zilker RPT', board: 'Heltec T096' });
  const c = new RepeaterClient(port);
  assert.equal(await c.getName(), 'AUS-Zilker RPT');
  assert.equal(await c.getBoard(), 'Heltec T096');
  const silent = new RepeaterClient(fakePort({}));
  assert.equal(await silent.getName(), '');
  assert.equal(await silent.getBoard(), '');
});

test('reads the public key for checking a wipe', async () => {
  const hex = 'AB'.repeat(32);
  assert.equal(await new RepeaterClient(fakePort({ 'get public.key': `> ${hex}` })).getPublicKey(), hex.toLowerCase());
  assert.equal(await new RepeaterClient(fakePort({ 'get public.key': '> nope' })).getPublicKey(), '');
});

import { ownerInfoLine, ownerInfoBytes, ownerInfoProblem, OWNER_INFO_MAX_BYTES } from '../public/js/repeater.js';

test('owner info: lines become |, trimmed, 119-byte limit counted in bytes', () => {
  assert.equal(ownerInfoLine('  Alex (alex@example.com)\n Discord @alex \n\n'), 'Alex (alex@example.com)|Discord @alex');
  assert.equal(OWNER_INFO_MAX_BYTES, 119);
  assert.equal(ownerInfoProblem('a'.repeat(119)), '');
  assert.match(ownerInfoProblem('a'.repeat(120)), /at most 119/);
  assert.equal(ownerInfoBytes('é'), 2);
  assert.match(ownerInfoProblem('é'.repeat(60)), /this is 120/);
});

test('owner info: read with line breaks, written as one | line, unsupported firmware is null', async () => {
  const port = fakePort({
    'get owner.info': '> Alex|Discord @alex',
    'set owner.info Alex|Discord @alex': 'OK',
  });
  const c = new RepeaterClient(port);
  assert.equal(await c.getOwnerInfo(), 'Alex\nDiscord @alex');
  await c.setOwnerInfo('Alex\nDiscord @alex');
  assert.deepEqual(port.sent.slice(-1), ['set owner.info Alex|Discord @alex']);
  const old = new RepeaterClient(fakePort({ 'get owner.info': 'unknown config: owner.info' }));
  assert.equal(await old.getOwnerInfo(), null);
  const empty = new RepeaterClient(fakePort({ 'get owner.info': '> ' }));
  assert.equal(await empty.getOwnerInfo(), '');
  await assert.rejects(c.setOwnerInfo('x'.repeat(120)), /at most 119/);
});
