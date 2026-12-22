// Assert-based self-check for the Obsidian vault module (no Obsidian launch, no real config touched).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseObsidianVaults, createObsidian, defaultObsidianConfigPath, launchObsidianUri } from './obsidian.mjs';

let n = 0;
function ok(cond, msg) { assert.ok(cond, msg); n++; }
function eq(a, b, msg) { assert.deepEqual(a, b, msg); n++; }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ashua-obsidian-test-'));
const fixturePath = path.join(tmp, 'obsidian.json');
const fixture = {
  vaults: {
    zeta: { path: 'D:\\Vaults\\Zeta', ts: 1 },
    alpha: { path: 'D:\\Vaults\\Alpha Vault', ts: 2, open: true },
    dupA: { path: 'D:\\Other\\Shared' },
    dupB: { path: 'D:\\Vaults\\Shared', open: true },
    dupC: { path: 'D:\\Third\\Shared' },
    beta: { path: 'C:\\Vaults\\beta', ts: 3 },
    nopath: { ts: 4 },
    badpath: { path: '   ' },
    numpath: { path: 42 },
    evil: { path: 'D:\\Vaults\\bad\u0001name' }
  }
};
fs.writeFileSync(fixturePath, JSON.stringify(fixture));

// 1. list parsing via env override (ASHUA_OBSIDIAN_CONFIG) + file read.
const env = { APPDATA: path.join(tmp, 'no-appdata'), ASHUA_OBSIDIAN_CONFIG: fixturePath };
eq(defaultObsidianConfigPath(env), path.resolve(fixturePath), 'env override resolves');
eq(defaultObsidianConfigPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }), 'C:\\Users\\x\\AppData\\Roaming\\obsidian\\obsidian.json', 'default APPDATA path');
eq(defaultObsidianConfigPath({}), '', 'no APPDATA, no override -> empty path');

const lister = createObsidian({ env, launch: async () => true });
const listed = lister.listVaults();
eq(listed.ok, true, 'fixture config ok');
eq(listed.error, '', 'fixture config no error');
eq(listed.vaults, [
  { name: 'Alpha Vault', active: true },
  { name: 'Shared', active: true },
  { name: 'beta', active: false },
  { name: 'Zeta', active: false }
], 'active first then case-insensitive name; deduped by name; invalid rows skipped');
eq(Object.keys(listed.vaults[0]).sort(), ['active', 'name'], 'vault rows expose only name + active');

// 2. missing / malformed config.
const missing = createObsidian({ configPath: path.join(tmp, 'does-not-exist.json'), launch: async () => true });
eq(missing.listVaults(), { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] }, 'missing config');
eq(await missing.openVault('Alpha Vault'), 'OBSIDIAN_UNAVAILABLE', 'openVault on missing config');
const malformedPath = path.join(tmp, 'malformed.json');
fs.writeFileSync(malformedPath, '{ not json');
eq(createObsidian({ configPath: malformedPath }).listVaults(), { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] }, 'malformed JSON');
for (const bad of ['null', '[]', '{}', '{"vaults":[]}', '{"vaults":"x"}', '"str"']) {
  const p = path.join(tmp, 'bad-' + Buffer.from(bad).toString('hex') + '.json');
  fs.writeFileSync(p, bad);
  eq(createObsidian({ configPath: p }).listVaults(), { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] }, 'bad shape: ' + bad);
}
const emptyPath = path.join(tmp, 'empty.json');
fs.writeFileSync(emptyPath, '{"vaults":{}}');
eq(createObsidian({ configPath: emptyPath }).listVaults(), { ok: true, error: '', vaults: [] }, 'empty vault map is ok with no vaults');
eq(createObsidian({ configPath: '' }).listVaults(), { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] }, 'empty config path');
eq(parseObsidianVaults(null), [], 'parse null');
eq(parseObsidianVaults({ vaults: {} }), [], 'parse empty');

// 3. default APPDATA location works without the env override.
const appdata = path.join(tmp, 'roaming');
fs.mkdirSync(path.join(appdata, 'obsidian'), { recursive: true });
fs.writeFileSync(path.join(appdata, 'obsidian', 'obsidian.json'), JSON.stringify({ vaults: { a: { path: 'X:\\Vaults\\Deep Work', open: true } } }));
eq(createObsidian({ env: { APPDATA: appdata } }).listVaults().vaults, [{ name: 'Deep Work', active: true }], 'reads %APPDATA% fallback');

// 4. openVault accepts real names exactly and builds the fixed URI.
const launched = [];
const opener = createObsidian({ env, launch: async (uri) => { launched.push(uri); return { ok: true }; } });
eq(await opener.openVault('Alpha Vault'), 'VAULT OPENED', 'real vault opens');
eq(launched, ['obsidian://open?vault=Alpha%20Vault'], 'URI is encoded and fixed');
eq(await opener.openVault('Shared'), 'VAULT OPENED', 'deduped vault opens');
eq(launched[1], 'obsidian://open?vault=Shared', 'second URI');

// 5. unknown / evil names rejected before any launcher call.
const countBefore = launched.length;
for (const evil of ['Nope', 'alpha vault', ' Alpha Vault', 'Alpha Vault ', '', 'Alpha Vault&x=1', 'obsidian://open?vault=Alpha%20Vault', "Alpha Vault'", '../Alpha Vault', '__proto__', 'constructor', 'toString', null, undefined, 42, {}, ['Alpha Vault'], 'bad\u0001name']) {
  eq(await opener.openVault(evil), 'UNKNOWN_VAULT', 'rejects ' + JSON.stringify(evil));
}
eq(launched.length, countBefore, 'launcher never called for rejected names');

// 6. launcher failures map to honest results.
eq(await createObsidian({ env, launch: async () => { throw new Error('spawn failed'); } }).openVault('Shared'), 'OPEN_FAILED', 'throwing launcher -> OPEN_FAILED');
eq(await createObsidian({ env, launch: async () => false }).openVault('Shared'), 'OPEN_FAILED', 'false launcher -> OPEN_FAILED');
eq(await createObsidian({ env, launch: async () => ({ ok: false }) }).openVault('Shared'), 'OPEN_FAILED', '{ok:false} launcher -> OPEN_FAILED');
eq(await createObsidian({ env, launch: async () => ({ ok: false, unavailable: true }) }).openVault('Shared'), 'OBSIDIAN_UNAVAILABLE', 'unavailable launcher -> OBSIDIAN_UNAVAILABLE');
eq(await createObsidian({ env, launch: async () => true }).openVault('Shared'), 'VAULT OPENED', 'true launcher -> VAULT OPENED');
eq(await createObsidian({ env, platform: 'linux' }).openVault('Shared'), 'OBSIDIAN_UNAVAILABLE', 'default launcher on non-Windows is unavailable without spawning');

// 7. default Windows launcher mechanics without launching anything: fixed rundll32.exe + argv + detached/spawn/error paths.
function fakeSpawn(outcome) {
  const calls = [];
  const fn = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    if (outcome === 'throw') throw new Error('spawn failed');
    process.nextTick(() => child.emit(outcome === 'error' ? 'error' : 'spawn'));
    return child;
  };
  fn.calls = calls;
  return fn;
}
{
  const fake = fakeSpawn('spawn');
  eq(await launchObsidianUri('obsidian://open?vault=Deep%20Work', 'win32', fake), { ok: true }, 'default launcher resolves ok on spawn');
  eq(fake.calls.length, 1, 'one child spawned');
  eq(fake.calls[0].exe, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), 'fixed rundll32.exe path');
  eq(fake.calls[0].args, ['url.dll,FileProtocolHandler', 'obsidian://open?vault=Deep%20Work'], 'fixed argv, no shell');
  eq(fake.calls[0].opts, { detached: true, stdio: 'ignore', windowsHide: true }, 'detached, ignored stdio, hidden');
  eq(await launchObsidianUri('obsidian://open?vault=Deep%20Work', 'win32', fakeSpawn('error')), { ok: false }, 'spawn error -> ok:false');
  eq(await launchObsidianUri('obsidian://open?vault=Deep%20Work', 'win32', fakeSpawn('throw')), { ok: false }, 'spawn throw -> ok:false');
  eq(await launchObsidianUri('obsidian://open?vault=Deep%20Work', 'linux', fakeSpawn('spawn')), { ok: false, unavailable: true }, 'non-Windows default never spawns');
  const viaDefault = createObsidian({ env, platform: 'win32', spawnFn: fakeSpawn('spawn') });
  eq(await viaDefault.openVault('Alpha Vault'), 'VAULT OPENED', 'openVault through default Windows launcher');
  eq(await createObsidian({ env, platform: 'win32', spawnFn: fakeSpawn('error') }).openVault('Alpha Vault'), 'OPEN_FAILED', 'openVault with failing OS handler -> OPEN_FAILED');
}

console.log('obsidian vault assertions: ' + n + ' ok');
