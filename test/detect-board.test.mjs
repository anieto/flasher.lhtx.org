/** Board detection against fake radios: MeshCore CLI, USB companion, Meshtastic, silent. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { MeshPort } from '../public/js/port.js';
import { boardsForName, boardsForMeshtastic, chipForUsb, describeDetection, detectBoard, meshtasticHello, parseMeshtastic, KNOWN_IDS } from '../public/js/detect-board.js';

const BOARDS = JSON.parse(readFileSync(new URL('../public/boards.json', import.meta.url), 'utf8')).boards;
const enc = (s) => [...new TextEncoder().encode(s)];

/** A MeshPort whose writes go to `radio(bytes, reply)`; reply() feeds bytes back. */
function portTo(radio, usb = {}) {
  const p = new MeshPort({ getInfo: () => usb });
  p._write = async (b) => { radio([...b], (out) => p._ingest(Uint8Array.from(out))); };
  return p;
}
const cli = (answers) => {
  let line = '';
  return (bytes, reply) => {
    for (const c of String.fromCharCode(...bytes)) {
      if (c === '\n') continue;
      if (c !== '\r') { line += c; continue; }
      reply(enc(`${line}\r\n  -> ${answers[line] ?? 'Unknown command'}\r\n`));
      line = '';
    }
  };
};
const pb = (field, body) => [(field << 3) | 2, body.length, ...body];
const mtMessage = (body) => [0x94, 0xc3, body.length >> 8, body.length & 255, ...body];
// metadata { firmware_version: "2.7.4", hw_model: 127 }, after an unrelated my_info
const METADATA = [...mtMessage([0x08, 1, ...pb(3, [0x08, 5])]), ...mtMessage([0x08, 2, ...pb(13, [...pb(1, enc('2.7.4')), 9 << 3, 127])])];

test('every board it can suggest is in the board list', () => {
  const ids = new Set(BOARDS.map((b) => b.id));
  assert.deepEqual(KNOWN_IDS.filter((id) => !ids.has(id)), []);
});

test('names match exactly, so a near neighbor is never suggested', () => {
  assert.deepEqual(boardsForName('Heltec T096'), ['heltec-mesh-node-t096']);
  assert.deepEqual(boardsForName('heltec v4.3 oled'), ['heltec-v4']);
  assert.deepEqual(boardsForName('Heltec V4 R8 OLED'), []);
  assert.deepEqual(boardsForName('Generic ESP32'), []);
  assert.deepEqual(boardsForName(''), []);
  assert.equal(boardsForName('Heltec V3').length, 3, 'three boards share this name');
});

test('a repeater is asked for its board and version', async () => {
  const p = portTo(cli({ 'get role': '> repeater', board: 'Heltec T096', ver: 'PowerSaving19.1227 (Build: 27-Dec-2026)' }), { usbVendorId: 0x239a, usbProductId: 0x8029 });
  const r = await detectBoard(p);
  assert.deepEqual([r.firmware, r.name, r.version, r.ids], ['meshcore', 'Heltec T096', 'PowerSaving19.1227', ['heltec-mesh-node-t096']]);
});

test('a USB companion answers from its device info', async () => {
  const info = new Uint8Array(82);
  info[0] = 13; info[1] = 14;
  info.set(enc('RAK 4631'), 20);
  info.set(enc('v1.19.0'), 60);
  const p = portTo((b, reply) => { if (b[0] === 0x3c && b[3] === 22) reply([0x3e, info.length, 0, ...info]); });
  const r = await detectBoard(p);
  assert.deepEqual([r.firmware, r.version, r.ids], ['meshcore', 'v1.19.0', ['rak-wisblock-wismesh-rak-4631']]);
});

test('a Meshtastic radio is recognized by its hardware model', async () => {
  const p = portTo((b, reply) => { if (b.length > 32 && b[0] === 0xc3) { reply(METADATA.slice(0, 15)); reply(METADATA.slice(15)); } });
  const r = await detectBoard(p);
  assert.deepEqual([r.firmware, r.version, r.ids], ['meshtastic', '2.7.4', ['heltec-mesh-node-t096']]);
  assert.equal(p.onBytes, null, 'the tap is removed');
});

test('a silent radio falls back to its USB id, and says nothing it cannot know', async () => {
  const p = portTo(() => {}, { usbVendorId: 0x2886, usbProductId: 0x1667 });
  const r = await detectBoard(p, { meshtasticTimeout: 50 });
  assert.equal(r.firmware, '');
  assert.equal(r.ids.length, 2);
  assert.match(describeDetection({ ...r, ids: [], chip: 'nrf52' }, []), /can't tell which board.*Bluetooth companions never answer over USB/);
});

test('Meshtastic parsing survives noise, truncation and unknown models', () => {
  assert.equal(parseMeshtastic([]), null);
  assert.equal(parseMeshtastic(METADATA.slice(0, -1)), null);
  assert.equal(parseMeshtastic([0x94, 0xc3, 0xff, 0xff, 1, 2, ...METADATA]).model, 127);
  assert.equal(parseMeshtastic([...enc('boot log\r\n'), ...METADATA]).version, '2.7.4');
  assert.deepEqual(boardsForMeshtastic(9999).ids, []);
  assert.deepEqual([...meshtasticHello().slice(32)], [0x94, 0xc3, 0, 2, 0x18, 1]);
});

test('chip families from USB ids', () => {
  assert.equal(chipForUsb('239a:8029'), 'nrf52');
  assert.equal(chipForUsb('303a:1001'), 'esp32');
  assert.equal(chipForUsb('10c4:ea60'), 'esp32');
  assert.equal(chipForUsb('ffff:0001'), '');
});
