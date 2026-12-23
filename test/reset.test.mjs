import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanionClient, CMD, RESP } from '../public/js/companion.js';
import { RepeaterClient } from '../public/js/repeater.js';
import { resetConfirmed, resetLosses, factoryReset, RESET_WORD } from '../public/js/reset.js';

function fakeTransport(answer) {
  return {
    sent: [], frame: null,
    async sendPayload(bytes) { this.sent.push([...bytes]); this.frame = answer; },
    takeFrame() { const f = this.frame; this.frame = null; return f; },
    clearFrames() { this.frame = null; },
  };
}

function fakePort(replies) {
  return {
    sent: [], pending: null,
    clearAll() { this.pending = null; },
    async sendLine(line) { this.sent.push(line); this.pending = replies[line] ?? null; },
    takeCliReply() { const r = this.pending; this.pending = null; return r; },
  };
}

test('companion reset sends CMD_FACTORY_RESET then the word "reset"', async () => {
  const t = fakeTransport(Uint8Array.from([RESP.OK]));
  assert.equal(await new CompanionClient(t).factoryReset(), 'ok');
  assert.deepEqual(t.sent[0], [CMD.FACTORY_RESET, ...new TextEncoder().encode('reset')]);
  assert.equal(CMD.FACTORY_RESET, 51);
});

test('companion reset: silence is the normal outcome, ERR is a failure', async () => {
  assert.equal(await new CompanionClient(fakeTransport(null)).factoryReset({ wait: 60 }), 'sent');
  await assert.rejects(new CompanionClient(fakeTransport(Uint8Array.from([RESP.ERR, 3]))).factoryReset(), /Factory reset/);
});

test('repeater reset erases, then reboots', async () => {
  const port = fakePort({ erase: 'File system erase: OK' });
  assert.equal(await new RepeaterClient(port).factoryReset(), 'ok');
  assert.deepEqual(port.sent, ['erase', 'reboot']);
});

test('a failed erase does not reboot', async () => {
  const port = fakePort({ erase: 'File system erase: Err' });
  await assert.rejects(new RepeaterClient(port).factoryReset(), /Err/);
  assert.deepEqual(port.sent, ['erase']);
});

test('the confirm word', () => {
  assert.equal(RESET_WORD, 'RESET');
  assert.equal(resetConfirmed(' reset '), true);
  assert.equal(resetConfirmed('RESE'), false);
  assert.equal(resetConfirmed(''), false);
});

test('the losses name the identity for both roles', () => {
  for (const kind of ['companion', 'repeater']) assert.match(resetLosses(kind).join(' '), /public key/);
  assert.match(resetLosses('companion').join(' '), /contacts/);
  assert.match(resetLosses('repeater').join(' '), /password/);
});

test('factoryReset refuses a client without the call', async () => {
  await assert.rejects(factoryReset({}), /cannot be reset/);
});
