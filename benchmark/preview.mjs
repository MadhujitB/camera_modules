#!/usr/bin/env node
// Preview smoothness scenario (docs/BENCHMARK_SPEC.md section 9).
// Per run: cold-start the camera screen, wait for preview, settle, then collect SurfaceFlinger
// per-layer frame statistics for --duration seconds with no captures. The preview layer is the
// app layer that presented the most frames (native: the PreviewView SurfaceView).
// The display refresh rate is fixed at --refresh Hz during the test (Pixel 8 otherwise switches
// between 30 and 60 Hz, and the switches drop preview frames), then restored.
//
// Usage: node benchmark/preview.mjs --app android [--runs 3] [--duration 30] [--refresh 60]
//          [--cooldown 15] [--max-temp <C>] [--serial <s>] [--out <dir>]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS } from './apps.mjs';
import { shell } from './lib/adb.mjs';
import {
  clearLog, connect, csvWriter, ensureAwake, maxStartTemp, sleep, thermalStatus, waitForCool,
} from './lib/device.mjs';
import { openBenchStream } from './lib/logstream.mjs';
import { histogramPercentile, parseLayerTimeStats } from './lib/parse.mjs';
import { summarize } from './lib/stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const appKey = arg('app', 'android');
const app = APPS[appKey];
if (!app) throw new Error(`Unknown app "${appKey}". Use one of: ${Object.keys(APPS).join(', ')}`);
const runs = Number(arg('runs', 3));
const durationS = Number(arg('duration', 30));
const refreshHz = Number(arg('refresh', 60));
const cooldownS = Number(arg('cooldown', 15));

const dev = connect(arg('serial'));
const maxTemp = maxStartTemp(dev, arg('max-temp'));
const sh = (c) => shell(dev.adbPath, dev.serial, c).out;
const ts = (flag) => sh(`dumpsys SurfaceFlinger --timestats ${flag}`);

const outDir = arg('out', path.join(here, 'results'));
mkdirSync(outDir, { recursive: true });
const base = `preview_${appKey}_${dev.model}`;
const writeRow = csvWriter(path.join(outDir, `${base}.csv`), [
  'run', 'duration_s', 'layer', 'frames', 'fps', 'dropped', 'dropped_pct',
  'gap_median_ms', 'gap_p95_ms', 'even_pct', 'skips', 'refresh_rates', 'start_temp_c', 'thermal_status',
]);

// Gap buckets, for a ~30 fps camera on a 60 Hz display (one display refresh = 16.7 ms):
//   32-34 ms  even: the frame was shown for exactly two refreshes
//   15-17 ms and 50-54 ms  jitter: the frame landed just after a refresh and was shown one refresh
//            late, and the next one on time. Average rate is unchanged; motion is slightly uneven.
//   >= 66 ms  skip: at least one camera frame never reached the screen (visible stutter).
const EVEN_MIN_MS = 32;
const EVEN_MAX_MS = 34;
const SKIP_MIN_MS = 66;

// ---- Fix the refresh rate, remembering the original values ----
const original = {
  min: sh('settings get system min_refresh_rate').trim(),
  peak: sh('settings get system peak_refresh_rate').trim(),
};
const restoreRefresh = () => {
  for (const [key, val] of [['min_refresh_rate', original.min], ['peak_refresh_rate', original.peak]]) {
    sh(val === 'null' || val === '' ? `settings delete system ${key}` : `settings put system ${key} ${val}`);
  }
  ts('-disable');
};
process.on('SIGINT', () => {
  restoreRefresh();
  process.exit(130);
});

console.log(
  `Preview: app=${appKey} device=${dev.model} (${dev.serial}) runs=${runs} duration=${durationS}s ` +
    `refresh=${refreshHz}Hz (was min=${original.min} peak=${original.peak}) max-temp=${maxTemp}C`,
);

const rows = [];
try {
  sh(`settings put system min_refresh_rate ${refreshHz}`);
  sh(`settings put system peak_refresh_rate ${refreshHz}`);

  for (let run = 1; run <= runs; run++) {
    const cool = await waitForCool(dev, maxTemp);
    const thermal = thermalStatus(dev);
    await ensureAwake(dev);
    sh(`am force-stop ${app.pkg}`);
    await sleep(1000);
    clearLog(dev);
    const stream = openBenchStream(dev.adbPath, dev.serial);
    await sleep(500);
    sh(`am start -W -n ${app.pkg}/${app.activity}`);
    const ready = await stream.waitFor((e) => e.event === 'preview_ready', 20000);
    stream.close();
    if (!ready) throw new Error(`Run ${run}: preview_ready not seen within 20 s`);
    await sleep(3000); // let auto-exposure and the camera frame rate settle

    ts('-disable');
    ts('-clear');
    ts('-enable');
    const t0 = Date.now();
    await sleep(durationS * 1000);
    const dump = ts('-dump');
    const measuredS = (Date.now() - t0) / 1000;
    ts('-disable');
    sh(`am force-stop ${app.pkg}`);

    const layer = parseLayerTimeStats(dump, app.pkg)[0];
    if (!layer || !layer.totalFrames) throw new Error(`Run ${run}: no frame statistics for ${app.pkg} layers`);
    const gaps = layer.presentToPresent;
    const row = {
      run,
      duration_s: measuredS.toFixed(1),
      layer: `"${layer.name.replace(/"/g, '')}"`,
      frames: layer.totalFrames,
      fps: layer.fps.toFixed(2),
      dropped: layer.droppedFrames,
      dropped_pct: ((100 * layer.droppedFrames) / (layer.totalFrames + layer.droppedFrames)).toFixed(2),
      gap_median_ms: histogramPercentile(gaps, 50),
      gap_p95_ms: histogramPercentile(gaps, 95),
      even_pct: (
        (100 * gaps.filter((b) => b.ms >= EVEN_MIN_MS && b.ms <= EVEN_MAX_MS).reduce((a, b) => a + b.count, 0)) /
        gaps.reduce((a, b) => a + b.count, 0)
      ).toFixed(1),
      skips: gaps.filter((b) => b.ms >= SKIP_MIN_MS).reduce((a, b) => a + b.count, 0),
      refresh_rates: layer.refreshRates.join('/'),
      start_temp_c: cool.tempC,
      thermal_status: thermal,
    };
    rows.push(row);
    writeRow(row);
    writeFileSync(path.join(outDir, `${base}_r${run}_timestats.txt`), dump);
    console.log(`  run ${run}:`, JSON.stringify(row));
    if (run < runs) await sleep(cooldownS * 1000);
  }
} finally {
  restoreRefresh();
}

const fps = summarize(rows.map((r) => Number(r.fps)));
const drops = rows.reduce((a, r) => a + r.dropped, 0);
const frames = rows.reduce((a, r) => a + r.frames, 0);
console.log(`\nWrote ${path.join(outDir, base)}.csv`);
const skips = rows.reduce((a, r) => a + r.skips, 0);
const even = summarize(rows.map((r) => Number(r.even_pct)));
console.log(
  `FPS median=${fps.median.toFixed(2)} min=${fps.min.toFixed(2)} max=${fps.max.toFixed(2)}; ` +
    `dropped ${drops} of ${frames + drops} (${((100 * drops) / (frames + drops)).toFixed(2)}%); ` +
    `skips ${skips}; even gaps median ${even.median.toFixed(1)}%`,
);
console.log(`Refresh rate restored (min=${original.min} peak=${original.peak}).`);
