#!/usr/bin/env node
// Startup scenario: cold or warm start of one app, N runs, writes a CSV.
// Usage: node benchmark/startup.mjs --app android --mode cold [--runs 30] [--cooldown 10]
//                                   [--serial <adb serial>] [--out <dir>]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS } from './apps.mjs';
import { adb, findAdb, getprop, listDevices, shell } from './lib/adb.mjs';
import { firstEvent, parseAmStart, parseBench } from './lib/parse.mjs';
import { summarize } from './lib/stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const appKey = arg('app', 'android');
const mode = arg('mode', 'cold');
const runs = Number(arg('runs', mode === 'cold' ? 30 : 30));
const cooldownS = Number(arg('cooldown', mode === 'cold' ? 10 : 5));
const app = APPS[appKey];
if (!app) throw new Error(`Unknown app "${appKey}". Use one of: ${Object.keys(APPS).join(', ')}`);
if (!['cold', 'warm'].includes(mode)) throw new Error('--mode must be cold or warm');

const adbPath = findAdb();
if (!adbPath) throw new Error('adb not found');
let serial = arg('serial');
if (!serial) {
  const ready = listDevices(adbPath).filter((d) => d.state === 'device');
  if (ready.length !== 1) throw new Error(`Pass --serial (found ${ready.length} ready devices)`);
  serial = ready[0].serial;
}
const model = getprop(adbPath, serial, 'ro.product.model').replace(/\s+/g, '');

/** Poll logcat until preview_ready shows up or the timeout expires. */
async function waitForPreview(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const log = adb(adbPath, serial, ['logcat', '-d', '-s', 'BENCH:I']).out;
    const events = parseBench(log);
    if (firstEvent(events, 'preview_ready')) return events;
    await sleep(200);
  }
  return parseBench(adb(adbPath, serial, ['logcat', '-d', '-s', 'BENCH:I']).out);
}

async function startOnce() {
  adb(adbPath, serial, ['logcat', '-c']);
  const r = shell(adbPath, serial, `am start -W -n ${app.pkg}/${app.activity}`);
  const am = parseAmStart(r.out);
  const events = await waitForPreview();
  // Cold: process start (app_start). Warm: the relaunch (activity_start).
  const baseline = firstEvent(events, mode === 'cold' ? 'app_start' : 'activity_start');
  const ready = firstEvent(events, 'preview_ready');
  return {
    status: am.status,
    total_ms: am.totalTime,
    wait_ms: am.waitTime,
    start_to_preview_ms: baseline && ready ? ready.t - baseline.t : null,
    got_preview: Boolean(ready),
  };
}

console.log(`Startup ${mode}: app=${appKey} device=${model} (${serial}) runs=${runs} cooldown=${cooldownS}s`);

const rows = [];
if (mode === 'warm') {
  // Prime once so the process exists, then background it between runs.
  await startOnce();
  await sleep(2000);
}

for (let i = 1; i <= runs; i++) {
  if (mode === 'cold') {
    shell(adbPath, serial, `am force-stop ${app.pkg}`);
    await sleep(1000);
  } else {
    shell(adbPath, serial, 'input keyevent KEYCODE_HOME');
    await sleep(2000);
  }
  const row = { run: i, ...(await startOnce()) };
  rows.push(row);
  console.log(`  #${i}`, JSON.stringify(row));
  if (i < runs) await sleep(cooldownS * 1000);
}

shell(adbPath, serial, `am force-stop ${app.pkg}`);

// ---- Output ----
const outDir = arg('out', path.join(here, 'results'));
mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `startup_${mode}_${appKey}_${model}.csv`);
const cols = ['run', 'status', 'total_ms', 'wait_ms', 'start_to_preview_ms', 'got_preview'];
writeFileSync(file, [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n') + '\n');

const good = rows.filter((r) => r.got_preview);
console.log(`\nWrote ${file}`);
console.log(`Runs with preview: ${good.length}/${rows.length}`);
for (const key of ['total_ms', 'start_to_preview_ms']) {
  const s = summarize(good.map((r) => r[key]).filter((v) => v !== null));
  console.log(`${key}: n=${s.n} median=${s.median} p95=${s.p95.toFixed?.(1)} std=${s.std.toFixed(1)} min=${s.min} max=${s.max}`);
}
