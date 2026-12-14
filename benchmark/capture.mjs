#!/usr/bin/env node
// Capture latency scenario (docs/BENCHMARK_SPEC.md section 8):
// per run: cold-start the camera screen, wait for preview, 1 warm-up capture (discarded),
// then N captures with a fixed gap. Latency = file_saved.t - shutter_tap.t.
//
// Usage: node benchmark/capture.mjs --app android [--captures 50] [--runs 3] [--gap 2]
//          [--cooldown 30] [--max-temp <C>] [--serial <s>] [--out <dir>] [--keep-photos]
// Results are appended after every run, so an interrupted scenario keeps finished runs.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS } from './apps.mjs';
import { shell } from './lib/adb.mjs';
import {
  clearLog, connect, csvWriter, ensureAwake, locate, maxStartTemp, sleep, tap, thermalStatus, waitForCool,
} from './lib/device.mjs';
import { openBenchStream } from './lib/logstream.mjs';
import { isBenchPhotoPath, pairCaptures } from './lib/parse.mjs';
import { summarize } from './lib/stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const flag = (name) => process.argv.includes(`--${name}`);

const appKey = arg('app', 'android');
const app = APPS[appKey];
if (!app) throw new Error(`Unknown app "${appKey}". Use one of: ${Object.keys(APPS).join(', ')}`);
const captures = Number(arg('captures', 50));
const runs = Number(arg('runs', 3));
const gapS = Number(arg('gap', 2));
const cooldownS = Number(arg('cooldown', 30));
const keepPhotos = flag('keep-photos');
const SAVE_TIMEOUT_MS = 15000;

const dev = connect(arg('serial'));
const maxTemp = maxStartTemp(dev, arg('max-temp'));
console.log(
  `Capture: app=${appKey} device=${dev.model} (${dev.serial}) runs=${runs} captures=${captures} gap=${gapS}s max-temp=${maxTemp}C`,
);

const outDir = arg('out', path.join(here, 'results'));
mkdirSync(outDir, { recursive: true });
const base = `capture_${appKey}_${dev.model}`;
const writeCapture = csvWriter(path.join(outDir, `${base}.csv`), ['run', 'id', 'warmup', 'latency_ms', 'w', 'h', 'bytes']);
const writeRunInfo = csvWriter(path.join(outDir, `${base}_runs.csv`), [
  'run', 'startTempC', 'batteryPct', 'coolTimedOut', 'thermalStart', 'thermalEnd', 'errors', 'missing', 'orphans',
]);

const rows = [];

for (let run = 1; run <= runs; run++) {
  const cool = await waitForCool(dev, maxTemp);
  const thermalStart = thermalStatus(dev);
  await ensureAwake(dev);
  shell(dev.adbPath, dev.serial, `am force-stop ${app.pkg}`);
  await sleep(1000);
  clearLog(dev);
  const stream = openBenchStream(dev.adbPath, dev.serial);
  await sleep(500); // let logcat attach before the app starts

  shell(dev.adbPath, dev.serial, `am start -W -n ${app.pkg}/${app.activity}`);
  const ready = await stream.waitFor((e) => e.event === 'preview_ready', 20000);
  if (!ready) {
    stream.close();
    throw new Error(`Run ${run}: preview_ready not seen within 20 s`);
  }
  await sleep(1500); // let auto-exposure settle

  const shutter = await locate(dev, 'Shutter');
  if (!shutter) {
    stream.close();
    throw new Error(`Run ${run}: shutter (accessibility label "Shutter") not found on screen`);
  }
  await sleep(1000); // uiautomator finished before measuring

  let errors = 0;
  // Capture 0 is the warm-up and is discarded.
  for (let i = 0; i <= captures; i++) {
    tap(dev, shutter);
    const tapEv = await stream.waitFor((e) => e.event === 'shutter_tap' && !e.seen, 3000);
    if (!tapEv) {
      errors++;
      console.log(`  run ${run} capture ${i}: tap not registered`);
      continue;
    }
    tapEv.seen = true;
    const saved = await stream.waitFor(
      (e) => (e.event === 'file_saved' && e.id === tapEv.id) || (e.event === 'error' && !e.seen),
      SAVE_TIMEOUT_MS,
    );
    if (!saved || saved.event === 'error') {
      if (saved) saved.seen = true;
      errors++;
      console.log(`  run ${run} capture ${i}: ${saved ? `error ${saved.msg}` : 'not saved in time'}`);
    }
    if (i < captures) await sleep(gapS * 1000);
  }
  await sleep(1000);
  stream.close();

  const { captures: paired, missing, orphans } = pairCaptures(stream.events);
  // Read after the captures, so it is not part of any measured interval.
  const thermalEnd = thermalStatus(dev);
  const warmupId = paired[0]?.id;
  for (const c of paired) {
    const row = { run, ...c, warmup: c.id === warmupId };
    rows.push(row);
    writeCapture(row);
  }
  const measured = paired.filter((c) => c.id !== warmupId).map((c) => c.latency_ms);
  const s = summarize(measured);
  writeRunInfo({
    run, startTempC: cool.tempC, batteryPct: cool.levelPct, coolTimedOut: cool.timedOut,
    thermalStart, thermalEnd, errors, missing: missing.length, orphans: orphans.length,
  });
  console.log(
    `  run ${run}: n=${s.n} median=${s.median} p95=${s.p95.toFixed(1)} min=${s.min} max=${s.max} ` +
      `errors=${errors} start=${cool.tempC} C battery=${cool.levelPct}% thermal=${thermalStart}->${thermalEnd}`,
  );

  shell(dev.adbPath, dev.serial, `am force-stop ${app.pkg}`);

  if (!keepPhotos) {
    // Delete only the photos this run created, inside the app's own folder.
    const paths = paired.map((c) => c.path).filter((p) => isBenchPhotoPath(p, app.pkg));
    for (let i = 0; i < paths.length; i += 20) {
      shell(dev.adbPath, dev.serial, `rm -f ${paths.slice(i, i + 20).join(' ')}`);
    }
  }

  if (run < runs) await sleep(cooldownS * 1000);
}

// ---- Summary ----
const all = rows.filter((r) => !r.warmup).map((r) => r.latency_ms);
const s = summarize(all);
const sizes = [...new Set(rows.map((r) => `${r.w}x${r.h}`))];
console.log(`\nWrote ${path.join(outDir, base)}.csv and _runs.csv`);
console.log(`All runs: n=${s.n} median=${s.median} p95=${s.p95.toFixed(1)} std=${s.std.toFixed(1)} min=${s.min} max=${s.max}`);
console.log(`Output sizes: ${sizes.join(', ')}${keepPhotos ? '' : ' (photos deleted)'}`);
