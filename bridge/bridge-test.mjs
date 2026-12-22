// Assert-based self-check for the pure bridge helpers. Run: npm test
import assert from 'node:assert/strict';
import {
  clamp,
  parseTimecodeMs,
  levelNormFromMul,
  tokenFromRequest,
  parseAdbDevice,
  parseMdnsConnectAddress
} from './core.mjs';

assert.equal(clamp(5, 0, 4), 4);
assert.equal(clamp(-3, 0, 4), 0);
assert.equal(parseTimecodeMs('00:01:02.500'), 62500);
assert.equal(parseTimecodeMs('01:00:00'), 3600000);
assert.equal(parseTimecodeMs('bad'), 0);
assert.equal(levelNormFromMul([[0.5]]), (20 * Math.log10(0.5) + 60) / 60);
assert.equal(levelNormFromMul([]), 0);
assert.equal(levelNormFromMul([[1e-12]]), 0);
assert.equal(levelNormFromMul([[2]]), 1);
assert.equal(tokenFromRequest('/ws?t=abc123', ''), 'abc123');
assert.equal(tokenFromRequest('/ws', 'a=1; deck_token=abc123; b=2'), 'abc123');
assert.equal(tokenFromRequest('/ws', ''), '');
assert.equal(parseAdbDevice('List of devices attached\n192.0.2.11:38113 device product:generic model:TEST_DEVICE\n'), '192.0.2.11:38113');
assert.equal(parseAdbDevice('List of devices attached\n192.0.2.11:38113 offline\n'), null);
assert.equal(parseMdnsConnectAddress('adb-X _adb-tls-connect._tcp 192.0.2.11:38113'), '192.0.2.11:38113');
assert.equal(parseMdnsConnectAddress('nothing'), null);
console.log('bridge core assertions: 16 ok');
