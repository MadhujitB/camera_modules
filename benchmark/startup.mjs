#!/usr/bin/env node
// Startup scenario: cold or warm start of one app, N runs, writes a CSV row after every run.
// Usage: node benchmark/startup.mjs --app android --mode cold [--runs 30] [--cooldown 10]
//          [--max-temp <C>] [--serial <adb serial>] [--out <dir>]
// --max-temp defaults to the phone's limit in lib/device.mjs (spec section 10).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS } from './apps.mjs';
import { shell } from './lib/adb.mjs';
import {
  clearLog, connect, csvWriter, ensureAwake, maxStartTemp, sleep, thermalStatus, waitForCool,
} from './lib/device.mjs';
import { openBenchStream } from './lib/logstream.mjs';
import { parseAmStart } from './lib/parse.mjs';
import { summarize } from './lib/stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const appKey = arg('app', 'android');
const mode = arg('mode', 'cold');
const runs = Number(arg('runs', 30));
const cooldownS = Number(arg('cooldown', mode === 'cold' ? 10 : 5));
const app = APPS[appKey];
if (!app) throw new Error(`Unknown app "${appKey}". Use one of: ${Object.keys(APPS).join(', ')}`);
if (!['cold', 'warm'].includes(mode)) throw new Error('--mode must be cold or warm');

const dev = connect(arg('serial'));
const maxTemp = maxStartTemp(dev, arg('max-temp'));
const sh = (c) => shell(dev.adbPath, dev.serial, c);

/**
 * One launch. Events come from a live logcat stream opened before the launch, so the harness
 * does not poll the phone while the app is starting.
 */
async function startOnce() {
  clearLog(dev);
  const stream = openBenchStream(dev.adbPath, dev.serial);
  await sleep(500); // let logcat attach before launching
  const am = parseAmStart(sh(`am start -W -n ${app.pkg}/${app.activity}`).out);
  // Cold: process start (app_start). Warm: the relaunch (activity_start).
  const baselineName = mode === 'cold' ? 'app_start' : 'activity_start';
  const ready = await stream.waitFor((e) => e.event === 'preview_ready', 20000);
  const baseline = stream.events.find((e) => e.event === baselineName);
  stream.close();
  return {
    status: am.status,
    total_ms: am.totalTime,
    wait_ms: am.waitTime,
    start_to_preview_ms: baseline && ready ? ready.t - baseline.t : null,
    got_preview: Boolean(ready),
  };
}

console.log(
  `Startup ${mode}: app=${appKey} device=${dev.model} (${dev.serial}) runs=${runs} cooldown=${cooldownS}s max-temp=${maxTemp}C`,
);
await ensureAwake(dev);

const outDir = arg('out', path.join(here, 'results'));
mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `startup_${mode}_${appKey}_${dev.model}.csv`);
const cols = [
  'run', 'status', 'total_ms', 'wait_ms', 'start_to_preview_ms', 'got_preview',
  'start_temp_c', 'battery_pct', 'thermal_status', 'cool_timed_out',
];
const writeRow = csvWriter(file, cols);

if (mode === 'warm') {
  // Prime once so the process exists, then background it between runs.
  sh(`am force-stop ${app.pkg}`);
  await sleep(1000);
  await startOnce();
  await sleep(2000);
}

const rows = [];
for (let i = 1; i <= runs; i++) {
  const cool = await waitForCool(dev, maxTemp);
  const thermal = thermalStatus(dev);
  if (mode === 'cold') {
    sh(`am force-stop ${app.pkg}`);
    await sleep(1000);
  } else {
    sh('input keyevent KEYCODE_HOME');
    await sleep(2000);
  }
  const row = {
    run: i,
    ...(await startOnce()),
    start_temp_c: cool.tempC,
    battery_pct: cool.levelPct,
    thermal_status: thermal,
    cool_timed_out: cool.timedOut,
  };
  rows.push(row);
  writeRow(row);
  console.log(`  #${i}`, JSON.stringify(row));
  if (i < runs) await sleep(cooldownS * 1000);
}

sh(`am force-stop ${app.pkg}`);

const good = rows.filter((r) => r.got_preview);
console.log(`\nWrote ${file}`);
console.log(`Runs with preview: ${good.length}/${rows.length}`);
const flagged = rows.filter((r) => r.thermal_status > 0 || r.cool_timed_out).length;
if (flagged) console.log(`Runs flagged (thermal status > 0 or started above ${maxTemp} C): ${flagged}`);
for (const key of ['total_ms', 'start_to_preview_ms']) {
  const s = summarize(good.map((r) => r[key]).filter((v) => v !== null));
  console.log(`${key}: n=${s.n} median=${s.median} p95=${s.p95.toFixed(1)} std=${s.std.toFixed(1)} min=${s.min} max=${s.max}`);
}
