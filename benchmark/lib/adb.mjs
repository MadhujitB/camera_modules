// Shared adb helpers for the benchmark harness. No external dependencies.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export function findAdb() {
  const candidates = [];
  for (const v of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (v) candidates.push(path.join(v, 'platform-tools', 'adb.exe'), path.join(v, 'platform-tools', 'adb'));
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }
  for (const c of candidates) if (existsSync(c)) return c;
  // Fall back to PATH.
  const probe = spawnSync('adb', ['version'], { encoding: 'utf8' });
  return probe.status === 0 ? 'adb' : null;
}

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, ...opts });
  return {
    ok: r.status === 0,
    status: r.status,
    // Some tools (java -version) print to stderr.
    out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(),
    error: r.error ? String(r.error.message ?? r.error) : null,
  };
}

export function adb(adbPath, serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return run(adbPath, full);
}

export function shell(adbPath, serial, command) {
  return adb(adbPath, serial, ['shell', command]);
}

/** Returns [{serial, state}] for devices known to adb. */
export function listDevices(adbPath) {
  const r = run(adbPath, ['devices']);
  if (!r.ok) return [];
  return r.out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && p[0])
    .map(([serial, state]) => ({ serial, state }));
}

export function getprop(adbPath, serial, prop) {
  const r = shell(adbPath, serial, `getprop ${prop}`);
  return r.ok ? r.out : '';
}
