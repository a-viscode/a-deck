// Assert-based self-check for the Control bridge wrapper (no OS actions).
import assert from 'node:assert/strict';
import { parseControlConfig, createControl, SUPPORTED_ACTIONS } from './control.mjs';

const parsed = parseControlConfig({
  apps: {
    dsh: { processes: ['DSH'], launch: 'C:/Apps/DSH.exe', args: [] },
    'bad id': { processes: ['x'], launch: 'C:/x.exe' },
    'Bad Id': { processes: ['x'], launch: 'C:/x.exe' },
    missingProcess: { processes: [], launch: 'C:/x.exe' },
    missingLaunch: { processes: ['x'], launch: '' }
  }
});
assert.equal(parsed.enabled, true);
assert.deepEqual(Object.keys(parsed.apps), ['dsh']);
assert.deepEqual(parsed.apps.dsh.processes, ['DSH']);
assert.deepEqual(SUPPORTED_ACTIONS, ['open', 'toggle', 'quit']);
assert.equal(parseControlConfig(null).enabled, false);
assert.equal(parseControlConfig({ apps: {} }).enabled, false);

const calls = [];
const fakeRun = async (mode, appId, act) => {
  calls.push({ mode, appId, act });
  if (mode === 'status') {
    return { ok: true, apps: [{ id: 'dsh', open: true, windows: 1 }, { id: 'not-allowlisted', open: true, windows: 1 }] };
  }
  return { ok: true, result: 'WINDOW RAISED' };
};
const control = createControl({
  configPath: 'C:/fake/control-config.json',
  control: { apps: parsed.apps },
  runPs: fakeRun
});
const status = await control.status();
assert.equal(status.ok, true);
assert.deepEqual(status.apps, [{ id: 'dsh', open: true, windows: 1 }]);
assert.deepEqual(calls[0], { mode: 'status', appId: '', act: '' });

const unknown = await control.dispatch('not-allowlisted', 'open');
assert.equal(unknown.ok, false);
assert.equal(unknown.result, 'UNKNOWN_APP');
const unwired = await control.dispatch('dsh', 'new');
assert.equal(unwired.ok, false);
assert.equal(unwired.result, 'ACTION_NOT_WIRED');
assert.equal(calls.length, 1, 'rejected requests must not spawn the helper');

const raised = await control.dispatch('dsh', 'toggle');
assert.deepEqual(raised, { ok: true, result: 'WINDOW RAISED' });
assert.equal(calls.length, 2);
assert.deepEqual(calls[1], { mode: 'dispatch', appId: 'dsh', act: 'toggle' });

// OPEN on an already-open app raises its window; OPEN on a closed app uses the allowlisted launcher.
assert.deepEqual(await control.dispatch('dsh', 'open'), { ok: true, result: 'WINDOW RAISED' });
assert.equal(calls.length, 4);
assert.deepEqual(calls[2], { mode: 'status', appId: '', act: '' });
assert.deepEqual(calls[3], { mode: 'dispatch', appId: 'dsh', act: 'open' });

const launched = [];
const closedControl = createControl({
  configPath: 'C:/fake/control-config.json',
  control: { apps: parsed.apps },
  runPs: async (mode) => {
    if (mode === 'status') return { ok: true, apps: [{ id: 'dsh', open: false, windows: 0 }] };
    return { ok: true, result: 'CLOSE REQUESTED' };
  },
  launchApp: async (appId) => { launched.push(appId); return { ok: true, result: 'APPLICATION LAUNCHED' }; }
});
assert.deepEqual(await closedControl.dispatch('dsh', 'open'), { ok: true, result: 'APPLICATION LAUNCHED' });
assert.deepEqual(launched, ['dsh']);
assert.equal((await closedControl.dispatch('dsh', 'quit')).ok, true, 'quit still delegates to the helper');

const disabled = createControl({ configPath: 'C:/fake/control-config.json', control: null, runPs: fakeRun });
assert.equal(disabled.enabled, false);
assert.equal((await disabled.status()).ok, false);
assert.equal((await disabled.dispatch('dsh', 'open')).result, 'UNKNOWN_APP');

console.log('control bridge assertions: 20 ok');
