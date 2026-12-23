import assert from 'node:assert/strict';
import test from 'node:test';
import { CompanionClient } from '../public/js/companion.js';
import { RepeaterClient } from '../public/js/repeater.js';
import { planCompanion, runPlan } from '../public/js/configure.js';
import {
  hashtagSecret, validateDirectory, defaultSelection, planChannels,
} from '../public/js/directory.js';

/** Transport that records what was sent and replies with queued frames. */
function mockTransport(replies = []) {
  return {
    sent: [],
    queue: [...replies],
    async sendPayload(bytes) {
      this.sent.push(Uint8Array.from(bytes));
      const next = this.queue.shift();
      if (next) this.frame = Uint8Array.from(next);
    },
    takeFrame() { const f = this.frame; this.frame = null; return f ?? null; },
    clearFrames() { this.frame = null; },
  };
}
const OK = [0];
const NOT_FOUND = [1, 2];
const KEY = '4d936a062daf3b0b115ca205791cae78287bed46d084f5dcaf4093f153cbc7aa';

/** A RESP_CODE_CHANNEL_INFO frame: code, index, name[32], secret[16]. */
function channelInfo(index, name = '', secretHex = '00'.repeat(16)) {
  const f = new Uint8Array(2 + 32 + 16);
  f[0] = 18;
  f[1] = index;
  f.set(new TextEncoder().encode(name), 2);
  f.set(Uint8Array.from(secretHex.match(/../g), (h) => parseInt(h, 16)), 34);
  return [...f];
}

test('hashtag secrets are the first 16 bytes of SHA-256 of the exact name', async () => {
  // Same derivation as MeshCore apps; checked against `printf '#meshtexas' | shasum -a 256`.
  const lower = await hashtagSecret('#meshtexas');
  const upper = await hashtagSecret('#MeshTexas');
  assert.match(lower, /^[0-9a-f]{32}$/);
  assert.notEqual(lower, upper, 'case changes the key');
  const { createHash } = await import('node:crypto');
  assert.equal(lower, createHash('sha256').update('#meshtexas').digest('hex').slice(0, 32));
});

test('setChannel sends index, NUL-padded name[32] and a 16-byte secret', async () => {
  const t = mockTransport([OK]);
  const secret = await hashtagSecret('#satmesh');
  await new CompanionClient(t).setChannel(3, '#satmesh', secret);
  const sent = t.sent[0];
  assert.equal(sent[0], 32, 'CMD_SET_CHANNEL');
  assert.equal(sent[1], 3);
  assert.equal(sent.length, 2 + 32 + 16, 'the 128-bit form the firmware accepts');
  assert.equal(new TextDecoder().decode(sent.subarray(2, 10)), '#satmesh');
  assert.equal(sent[10], 0, 'name is NUL-padded');
  assert.equal(Buffer.from(sent.subarray(34)).toString('hex'), secret);
});

test('setChannel refuses names the radio would truncate', async () => {
  const c = new CompanionClient(mockTransport([OK]));
  await assert.rejects(c.setChannel(1, `#${'a'.repeat(31)}`, '00'.repeat(16)), /longer than the radio stores/);
});

test('getChannel reads a slot, marks empty ones, and returns null past the end', async () => {
  const secret = await hashtagSecret('#bot');
  const t = mockTransport([channelInfo(1, '#bot', secret), channelInfo(2), NOT_FOUND]);
  const c = new CompanionClient(t);
  assert.deepEqual(await c.getChannel(1), { index: 1, name: '#bot', secret, empty: false });
  assert.equal((await c.getChannel(2)).empty, true);
  assert.equal(await c.getChannel(3), null);
  assert.deepEqual([...t.sent[0]], [31, 1], 'CMD_GET_CHANNEL, index');
});

test('addContact writes a room by key with no route and no advert time', async () => {
  const t = mockTransport([OK]);
  await new CompanionClient(t).addContact({ publicKey: KEY, name: 'SA Mesh RS' });
  const f = t.sent[0];
  // MyMesh::updateContactFromFrame: code, pub_key[32], type, flags, out_path_len, out_path[64], name[32], last_advert u32,
  // then the optional lat, lon and lastmod (u32 each), sent so lastmod is this computer's time
  assert.equal(f.length, 1 + 32 + 1 + 1 + 1 + 64 + 32 + 4 + 12);
  assert.equal(f[0], 9, 'CMD_ADD_UPDATE_CONTACT');
  assert.equal(Buffer.from(f.subarray(1, 33)).toString('hex'), KEY);
  assert.equal(f[33], 3, 'ADV_TYPE_ROOM');
  assert.equal(f[35], 0xff, 'OUT_PATH_UNKNOWN, so the radio floods until it learns a route');
  assert.equal(new TextDecoder().decode(f.subarray(100, 110)), 'SA Mesh RS');
});

test('hasContact answers from GET_CONTACT_BY_KEY', async () => {
  const t = mockTransport([[3, 1, 2, 3], NOT_FOUND]);
  const c = new CompanionClient(t);
  assert.equal(await c.hasContact(KEY), true);
  assert.equal(await c.hasContact(KEY), false);
  assert.equal(t.sent[0][0], 30, 'CMD_GET_CONTACT_BY_KEY');
  assert.equal(t.sent[0].length, 33);
});

test('deviceQuery reads the channel and contact limits (protocol v3+)', async () => {
  const f = new Uint8Array(82);
  f[0] = 13; f[1] = 10; f[2] = 175; f[3] = 40;
  const info = await new CompanionClient(mockTransport([[...f]])).deviceQuery();
  assert.equal(info.maxChannels, 40);
  assert.equal(info.maxContacts, 350);
});

test('planChannels fills empty slots only, and matches existing channels by key', async () => {
  const meshtexas = await hashtagSecret('#meshtexas');
  const bot = await hashtagSecret('#bot');
  const weather = await hashtagSecret('#weather');
  const slots = [
    { index: 0, name: 'Public', secret: '8b3387e9c5cdea6ac9e5edbaa115cd72', empty: false },
    { index: 1, name: '#bot', secret: bot, empty: false },
    { index: 2, name: '', secret: '00'.repeat(16), empty: true },
    { index: 3, name: 'Family', secret: 'ab'.repeat(16), empty: false },
    { index: 4, name: '', secret: '00'.repeat(16), empty: true },
  ];
  const plan = planChannels(slots, [
    { name: '#meshtexas', secret: meshtexas },
    { name: '#bot', secret: bot },
    { name: '#weather', secret: weather },
  ]);
  assert.deepEqual(plan.map((p) => [p.name, p.action, p.index]), [
    ['#meshtexas', 'add', 2],
    ['#bot', 'present', 1],
    ['#weather', 'add', 4],
  ]);
});

test('planChannels reports a full radio, and a same-name slot with the wrong key', async () => {
  const right = await hashtagSecret('#meshtexas');
  const wrong = await hashtagSecret('#MeshTexas');
  const slots = [
    { index: 0, name: 'Public', secret: '8b3387e9c5cdea6ac9e5edbaa115cd72', empty: false },
    { index: 1, name: '#MeshTexas', secret: wrong, empty: false },
  ];
  const [p] = planChannels(slots, [{ name: '#meshtexas', secret: right }]);
  assert.equal(p.action, 'full');
  assert.equal(p.clash, 1, 'the hand-typed capitalised channel is named, not treated as this one');
});

test('validateDirectory keeps good entries and drops what it could not write', () => {
  const dir = validateDirectory({
    version: 1,
    statewide: 'TX',
    regions: [
      { code: 'TX', name: 'Statewide', channels: [{ name: '#meshtexas', description: 'x' }, { name: '#MeshTexas' }], rooms: [] },
      { code: 'SAT', name: 'San Antonio', channels: [{ name: '#satmesh' }],
        rooms: [{ name: 'SA Mesh RS', publicKey: KEY.toUpperCase(), guestPassword: 'hello' }, { name: 'Bad', publicKey: 'xyz' }] },
    ],
  });
  assert.deepEqual(dir.dropped.sort(), ['#MeshTexas', 'Bad']);
  assert.equal(dir.regions[1].rooms[0].publicKey, KEY, 'keys are normalised to lowercase');
  const picked = defaultSelection(dir, 'SAT');
  assert.ok(picked.has('channel:#meshtexas'));
  assert.ok(picked.has('channel:#satmesh'));
  assert.ok(picked.has(`room:${KEY}`));
  assert.equal(defaultSelection(dir, 'HOU').has('channel:#satmesh'), false, 'other regions start unticked');
});

test('planCompanion adds channels and rooms, skipping a room already saved', async () => {
  const meshtexas = await hashtagSecret('#meshtexas');
  const calls = [];
  const client = {
    setName: async () => {}, setRadio: async () => {}, setTxPower: async () => {},
    setPathHashMode: async () => {}, setGps: async () => {}, setTime: async () => {}, sendFloodAdvert: async () => {},
    listChannels: async () => [
      { index: 0, name: 'Public', secret: '8b3387e9c5cdea6ac9e5edbaa115cd72', empty: false },
      { index: 1, name: '', secret: '00'.repeat(16), empty: true },
    ],
    setChannel: async (...a) => calls.push(['setChannel', ...a]),
    hasContact: async (key) => key === KEY,
    addContact: async (c) => calls.push(['addContact', c.name]),
  };
  const profile = { radio: {}, txPowerDbm: 22, pathHashMode: 1, minFirmwareForPathHash: '1.0', label: 'x', summary: 'x' };
  const steps = planCompanion(client, {
    name: 'Test', gps: false, device: { maxChannels: 2 }, selfInfo: {}, profile,
    channels: [{ name: '#meshtexas', secret: meshtexas }],
    rooms: [{ name: 'SA Mesh RS', publicKey: KEY }, { name: 'Other', publicKey: 'ab'.repeat(32) }],
  });
  const results = await runPlan(steps, () => {});
  assert.deepEqual(calls, [['setChannel', 1, '#meshtexas', meshtexas], ['addContact', 'Other']]);
  const rooms = results.find((r) => r.label.startsWith('Add 2 room'));
  assert.equal(rooms.detail, 'added Other; already saved: SA Mesh RS');
});

test('getPrivateKey reads the 128-hex identity from "get prv.key"', async () => {
  const sentLines = [];
  const port = {
    reply: null,
    clearAll() {},
    async sendLine(line) { sentLines.push(line); this.reply = `> ${'Ab'.repeat(64)}`; },
    takeCliReply() { const r = this.reply; this.reply = null; return r; },
  };
  const key = await new RepeaterClient(port).getPrivateKey();
  assert.equal(key, 'ab'.repeat(64));
  assert.deepEqual(sentLines, ['get prv.key']);
});

test('a room is stamped with this computer\'s time, so the app syncs it', async () => {
  const { CompanionClient, CMD } = await import('../public/js/companion.js');
  const sent = [];
  const client = new CompanionClient({
    async sendPayload(b) { sent.push([...b]); this.f = Uint8Array.from([0]); },
    takeFrame() { const f = this.f; this.f = null; return f ?? null; },
    clearFrames() { this.f = null; },
  });
  await client.addContact({ publicKey: 'ab'.repeat(32), name: 'SA Mesh RS', now: 1800000000 });
  const frame = Uint8Array.from(sent[0]);
  assert.equal(frame[0], CMD.ADD_UPDATE_CONTACT);
  assert.equal(frame.length, 1 + 32 + 3 + 64 + 32 + 4 + 12);
  assert.equal(new DataView(frame.buffer).getUint32(frame.length - 4, true), 1800000000);
});

test('the companion plan syncs the clock before adding rooms', async () => {
  const steps = planCompanion({}, {
    name: 'x', gps: false, device: {}, selfInfo: {}, profile: { radio: {}, txPower: 22, pathHashMode: 1 },
    rooms: [{ name: 'R', publicKey: 'ab'.repeat(32) }],
  }).map((s) => s.label);
  assert.ok(steps.indexOf('Sync clock') < steps.findIndex((l) => /room/.test(l)), steps.join(' | '));
});
