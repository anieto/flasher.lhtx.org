import assert from 'node:assert/strict';
import test from 'node:test';
import { QUICK, commandProblem, commandWarning, expectsNoReply, printable, redact, replyTimeout } from '../public/js/console.js';
import { CompanionClient } from '../public/js/companion.js';
import { STEP, impliedPath, nearestReachable, reachable } from '../public/js/steps.js';

const KEY = 'ab'.repeat(64);

test('destructive and secret commands need a second press; reading settings does not', () => {
  for (const c of ['erase', ' erase ', `set prv.key ${KEY}`, 'get prv.key', 'poweroff', 'shutdown', 'start ota']) assert.ok(commandWarning(c), c);
  for (const c of [...QUICK.repeater, ...QUICK.companion, 'log erase', 'reboot', 'set name Erase']) assert.equal(commandWarning(c), '', c);
});

test('a copied log has no keys or passwords', () => {
  const log = ['get prv.key', `  -> > ${KEY}`, 'password hunter2', '  -> password now: hunter2', 'set guest.password letmein', '  -> OK',
    'get guest.password', '  -> > letmein', 'set wifi.pwd my wifi pass', 'set mqtt3.password sesame', 'get bridge.secret', '  -> > s3cret', '> set pin 482913', '  > pin is now 482913', 'ping me', 'get radio', '  -> > 910.525,62.5,7,5'].join('\n');
  const out = redact(log);
  for (const secret of [KEY, 'hunter2', 'letmein', 'my wifi pass', 'sesame', 's3cret', '482913']) assert.ok(!out.includes(secret), secret);
  assert.ok(out.includes('> 910.525,62.5,7,5') && out.includes('ping me'));
});

test('command length follows the firmware buffers', () => {
  assert.equal(commandProblem('ver', 'repeater'), '');
  assert.ok(commandProblem('', 'repeater'));
  assert.ok(commandProblem('a\nb', 'repeater'));
  assert.ok(commandProblem('x'.repeat(159), 'repeater'));
  assert.equal(commandProblem('x'.repeat(159), 'companion'), '');
});

test('waits and silence', () => {
  assert.ok(expectsNoReply('reboot'));
  assert.ok(!expectsNoReply('reboot now'));
  assert.ok(replyTimeout('log') > replyTimeout('ver'));
});

test('output is readable text', () => {
  assert.equal(printable('ver\r\n  -> v1\u0007\r\n\u0000x'), 'ver\n  -> v1\nx');
});

test('companion text commands', async () => {
  const sent = [];
  const answer = (frame) => new CompanionClient({ frame: null, clearFrames() {}, async sendPayload(b) { sent.push([...b]); this.frame = Uint8Array.from(frame); }, takeFrame() { const f = this.frame; this.frame = null; return f; } });
  assert.equal(await answer([29, ...new TextEncoder().encode('> v1.19.0')]).runCli('ver'), '> v1.19.0');
  assert.deepEqual(sent[0], [66, 0x76, 0x65, 0x72]);
  await assert.rejects(answer([1, 1]).runCli('ver'), /1\.18 or newer/);
});

test('the console step needs a connected radio', () => {
  assert.equal(reachable({ client: null }, STEP.console), false);
  assert.equal(reachable({ client: {} }, STEP.console), true);
  assert.equal(impliedPath(STEP.console), 'console');
  assert.equal(nearestReachable({ path: 'console', client: null }, STEP.console), STEP.connect);
});
