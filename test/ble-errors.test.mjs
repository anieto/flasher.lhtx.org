import test from 'node:test';
import assert from 'node:assert/strict';
import { BleTransport } from '../public/js/ble.js';

const err = (name, message) => Object.assign(new Error(message), { name });

test('closing the picker stays silent', () => {
  assert.equal(BleTransport.explainRequestError(err('NotFoundError', 'User cancelled the requestDevice() chooser.')), '');
});

test('Bluetooth blocked in Chrome is explained, not swallowed', () => {
  const why = BleTransport.explainRequestError(err('NotFoundError', 'Web Bluetooth API globally disabled.'));
  assert.match(why, /bluetoothDevices/);
});

test('Bluetooth off on the computer is explained', () => {
  assert.match(BleTransport.explainRequestError(err('NotFoundError', 'Bluetooth adapter not available.')), /Bluetooth is off|Turn Bluetooth on/);
});

test('anything else passes its message through', () => {
  assert.equal(BleTransport.explainRequestError(err('SecurityError', 'Must be handling a user gesture.')), 'Must be handling a user gesture.');
});
