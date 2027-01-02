import assert from 'node:assert/strict';
import test from 'node:test';
import { commandsFor, fillFor, matchCommand, missingValue, searchCommands } from '../public/js/commands.js';
import { QUICK, commandProblem, commandWarning } from '../public/js/console.js';

const flat = (groups) => groups.flatMap((g) => g.items.flatMap((i) => i.commands));
const texts = (radio) => flat(commandsFor(radio)).map((c) => c.text);
const REPEATER = { kind: 'repeater', role: 'repeater', version: 'v1.19.0' };
const ROOM = { kind: 'repeater', role: 'room_server', version: 'v1.19.0' };
const COMPANION = { kind: 'companion', version: 'v1.19.0' };

test('each role gets its own commands, without repeats', () => {
  for (const radio of [REPEATER, ROOM, COMPANION]) {
    const t = texts(radio);
    assert.equal(new Set(t).size, t.length);
  }
  assert.ok(texts(REPEATER).includes('neighbors') && !texts(REPEATER).includes('room.post '));
  assert.ok(texts(ROOM).includes('room.post ') && !texts(ROOM).includes('neighbors') && !texts(ROOM).includes('set repeat '));
  assert.ok(!texts(COMPANION).some((c) => /neighbors|^region|password|erase/.test(c)));
});

test('quick buttons only offer what the list says that role has', () => {
  for (const [role, radio] of Object.entries({ repeater: REPEATER, room: ROOM, companion: COMPANION })) {
    assert.deepEqual(QUICK[role].filter((c) => !texts(radio).includes(c)), [], role);
  }
});

test('every command is well formed and its type tells the truth', () => {
  for (const c of [REPEATER, ROOM, COMPANION].flatMap((r) => flat(commandsFor(r)))) {
    assert.equal(commandProblem(c.text.trim(), 'repeater'), '', c.text);
    assert.equal(Boolean(c.value), c.text.endsWith(' '), `${c.text}: a trailing space means a value follows`);
    if (c.value) assert.ok(c.hint, `${c.text}: needs a hint`);
    if (/^(set |password|erase|reboot|poweroff|start )/.test(c.text)) assert.equal(c.type, 'change', c.text);
    if (/^get /.test(c.text)) assert.equal(c.type, 'read', c.text);
  }
});

test('everything under Careful asks twice, and nothing else does', () => {
  for (const radio of [REPEATER, COMPANION]) {
    for (const g of commandsFor(radio)) {
      for (const c of g.items.flatMap((i) => i.commands)) assert.equal(Boolean(commandWarning(c.text)), g.careful, c.text);
    }
  }
});

test('commands the firmware is too old for say so', () => {
  const needs = (radio, text) => flat(commandsFor(radio)).find((c) => c.text === text).needs;
  assert.equal(needs({ ...REPEATER, version: 'v1.15.0' }, 'get flood.max.advert'), '1.16');
  assert.equal(needs({ ...REPEATER, version: 'v1.14.0' }, 'poweroff'), '1.14.1');
  assert.equal(needs({ ...REPEATER, version: 'v1.11.0' }, 'region'), '');
  assert.equal(needs({ ...ROOM, version: 'v1.14.0' }, 'region'), '1.15');
  assert.equal(needs({ ...COMPANION, version: 'v1.18.0' }, 'gps fix'), '1.19');
  assert.equal(needs({ ...REPEATER, version: '' }, 'power'), '', 'an unknown version hides nothing');
  assert.equal(needs({ ...REPEATER, version: 'PowerSaving17.0901' }, 'power'), '');
  assert.equal(needs({ ...REPEATER, version: 'PowerSaving16.0901' }, 'power'), '1.17');
});

test('search looks at titles, descriptions, commands and group names', () => {
  const find = (q) => flat(searchCommands(commandsFor(REPEATER), q)).map((c) => c.text);
  assert.ok(find('battery').includes('stats-core'));
  assert.ok(find('TRANSMIT power').includes('set tx '));
  assert.ok(find('password').includes('password '));
  assert.deepEqual(find('zzz'), []);
  assert.equal(find('').length, texts(REPEATER).length);
});

test('help follows what is typed', () => {
  const g = commandsFor(REPEATER);
  assert.equal(matchCommand(g, 'set tx 2').text, 'set tx ');
  assert.equal(matchCommand(g, 'set flood.max.advert 8').text, 'set flood.max.advert ');
  assert.equal(matchCommand(g, 'powersaving').type, 'read');
  assert.equal(matchCommand(g, 'powersaving on').type, 'change');
  assert.equal(matchCommand(g, 'set txdelay 1'), null);
  assert.match(missingValue(g, 'set tx '), /needs something after it/);
  assert.equal(missingValue(g, 'powersaving'), '');
  assert.equal(missingValue(g, 'set tx 20'), '');
});

test('the clock command is filled in with the time', () => {
  const c = flat(commandsFor(REPEATER)).find((x) => x.text === 'time ');
  assert.equal(fillFor(c, 1798000000999), 'time 1798000000');
});

test('observer commands only show on observer firmware', () => {
  assert.ok(!texts(REPEATER).includes('get mqtt.status'));
  assert.ok(texts({ ...REPEATER, observer: true }).includes('get mqtt.status'));
});
