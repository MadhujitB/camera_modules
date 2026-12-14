#!/usr/bin/env node
// Sustained session (docs/BENCHMARK_SPEC.md sections 8-9): camera screen open for --duration
// seconds, one capture every --interval seconds.
//   every 1 s (on-device shell loop, one adb connection): process CPU time, battery temp, charge counter
//   every 5 s (halfway between captures): PSS (dumpsys meminfo), thermal status and sensors
//   after the session: whether the process died, and why (dumpsys activity exit-info, incl. MemoryLimiter)
//
// Usage: node benchmark/sustained.mjs --app android [--runs 3] [--duration 300] [--interval 5]
//          [--max-temp <C>] [--cooldown 60] [--serial <s>] [--out <dir>] [--keep-photos]
// --max-temp defaults to the phone's limit in lib/device.mjs. The run summary CSV is rewritten
// after every run, so an interrupted session keeps finished runs.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS } from './apps.mjs';
import { shell } from './lib/adb.mjs';
import {
  clearLog, connect, ensureAwake, locate, maxStartTemp, sleep, tap, waitForCool,
} from './lib/device.mjs';
import { openBenchStream } from './lib/logstream.mjs';
import {
  cpuPercent, isBenchPhotoPath, pairCaptures, parseExitInfo, parseMeminfoPss, parseSampleLine, parseThermal,
} from './lib/parse.mjs';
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
const durationS = Number(arg('duration', 300));
const intervalS = Number(arg('interval', 5));

const cooldownS = Number(arg('cooldown', 60));
const keepPhotos = process.argv.includes('--keep-photos');
const outDir = arg('out', path.join(here, 'results'));

const dev = connect(arg('serial'));
const maxTemp = maxStartTemp(dev, arg('max-temp'));
const sh = (c) => shell(dev.adbPath, dev.serial, c).out;
const clkTck = Number(sh('getconf CLK_TCK')) || 100;
const cores = Number(sh('nproc')) || 1;

function powered() {
  const b = sh('dumpsys battery');
  return /(AC|USB|Wireless) powered: true/.test(b);
}

/** Starts the on-device sampler loop for pid. Lines are parsed as they arrive. */
function startSampler(pid) {
  const bat = '/sys/class/power_supply/battery';
  const loop =
    `while true; do if [ -r /proc/${pid}/stat ]; then ` +
    `set -- $(cut -d' ' -f14,15 /proc/${pid}/stat); ` +
    `echo S $(cut -d' ' -f1 /proc/uptime) $1 $2 $(cat ${bat}/temp) $(cat ${bat}/charge_counter); ` +
    `else echo S $(cut -d' ' -f1 /proc/uptime) DEAD; fi; sleep 1; done`;
  const child = spawn(dev.adbPath, ['-s', dev.serial, 'shell', loop], { stdio: ['ignore', 'pipe', 'ignore'] });
  const samples = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const l of lines) {
      const s = parseSampleLine(l);
      if (s) samples.push(s);
    }
  });
  return { samples, stop: () => child.kill() };
}

const writeCsv = (file, cols, rows) =>
  writeFileSync(file, [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n') + '\n');
const fmt = (v, d = 1) => (Number.isFinite(v) ? Number(v.toFixed(d)) : '');

console.log(
  `Sustained: app=${appKey} device=${dev.model} (${dev.serial}) runs=${runs} duration=${durationS}s ` +
    `interval=${intervalS}s cores=${cores}`,
);
mkdirSync(outDir, { recursive: true });
const base = `sustained_${appKey}_${dev.model}`;
const summaries = [];

for (let run = 1; run <= runs; run++) {
  const cool = await waitForCool(dev, maxTemp);
  await ensureAwake(dev);
  const isPowered = powered();
  const exitBefore = new Set(parseExitInfo(sh(`dumpsys activity exit-info ${app.pkg}`)).map((e) => e.timestamp));

  sh(`am force-stop ${app.pkg}`);
  await sleep(1000);
  clearLog(dev);
  const stream = openBenchStream(dev.adbPath, dev.serial);
  await sleep(500);
  sh(`am start -W -n ${app.pkg}/${app.activity}`);
  if (!(await stream.waitFor((e) => e.event === 'preview_ready', 20000))) {
    stream.close();
    throw new Error(`Run ${run}: preview_ready not seen within 20 s`);
  }
  const pid = Number(sh(`pidof ${app.pkg}`).trim().split(/\s+/)[0]);
  await sleep(1500);
  const shutter = await locate(dev, 'Shutter');
  if (!shutter) {
    stream.close();
    throw new Error(`Run ${run}: shutter not found`);
  }
  await sleep(1000);

  // ---- Session ----
  const sampler = startSampler(pid);
  await sleep(1500); // first sample in place before t=0
  const t0 = Date.now();
  const slow = [];
  let leftForegroundAt = null;
  const steps = Math.floor(durationS / intervalS);
  for (let k = 0; k < steps; k++) {
    await sleep(Math.max(0, t0 + k * intervalS * 1000 - Date.now()));
    tap(dev, shutter);
    await sleep(Math.max(0, t0 + (k + 0.5) * intervalS * 1000 - Date.now()));
    const tSlow = (Date.now() - t0) / 1000;
    const pss = parseMeminfoPss(sh(`dumpsys meminfo ${app.pkg}`));
    const th = parseThermal(sh('dumpsys thermalservice'));
    // A notification, gesture or touch can send the camera screen to the background.
    const focus = sh('dumpsys window | grep mCurrentFocus');
    const foreground = focus.includes(`${app.pkg}/`);
    if (!foreground && leftForegroundAt === null) {
      leftForegroundAt = tSlow;
      console.log(`  run ${run}: camera screen left the foreground at ${fmt(tSlow)} s (${focus.trim()})`);
    }
    slow.push({
      t_s: fmt(tSlow), pss_kb: pss, thermal_status: th.status, cpu_temp_c: th.cpuC, skin_temp_c: th.skinC,
      foreground,
    });
  }
  await sleep(Math.max(0, t0 + durationS * 1000 - Date.now()));
  await sleep(1500); // let the last save land
  sampler.stop();
  stream.close();

  // ---- Death / kill check ----
  const alive = sh(`pidof ${app.pkg}`).trim().split(/\s+/).map(Number).includes(pid);
  const newExits = parseExitInfo(sh(`dumpsys activity exit-info ${app.pkg}`)).filter(
    (e) => !exitBefore.has(e.timestamp) && e.pid === pid,
  );
  const exit = newExits[0];
  sh(`am force-stop ${app.pkg}`);

  // ---- Per-second series ----
  const s = sampler.samples;
  const up0 = s.find((x) => !x.dead)?.uptime ?? 0;
  const t0Up = up0 + 1.5; // sampler started 1.5 s before t0
  const fast = [];
  for (let i = 1; i < s.length; i++) {
    fast.push({
      t_s: fmt(s[i].uptime - t0Up),
      cpu_pct: fmt(cpuPercent(s[i - 1], s[i], clkTck)),
      bat_temp_c: s[i].dead ? '' : s[i].batTempC,
      charge_uah: s[i].dead ? '' : s[i].chargeUah,
      dead: s[i].dead,
    });
  }
  const inSession = fast.filter((r) => r.t_s >= 0 && r.t_s <= durationS);
  writeCsv(path.join(outDir, `${base}_r${run}_1s.csv`), ['t_s', 'cpu_pct', 'bat_temp_c', 'charge_uah', 'dead'], inSession);
  writeCsv(path.join(outDir, `${base}_r${run}_5s.csv`), ['t_s', 'pss_kb', 'thermal_status', 'cpu_temp_c', 'skin_temp_c', 'foreground'], slow);

  // ---- Summary ----
  const { captures, missing } = pairCaptures(stream.events);
  const cpu = summarize(inSession.map((r) => Number(r.cpu_pct)).filter(Number.isFinite));
  const cpuMean = cpu.n ? inSession.reduce((a, r) => a + (Number(r.cpu_pct) || 0), 0) / cpu.n : NaN;
  const pss = slow.map((r) => r.pss_kb).filter(Number.isFinite);
  const temps = inSession.map((r) => Number(r.bat_temp_c)).filter((v) => v > 0);
  const charges = inSession.map((r) => Number(r.charge_uah)).filter((v) => v > 0);
  const lat = summarize(captures.map((c) => c.latency_ms));
  const row = {
    run,
    start_temp_c: cool.tempC,
    battery_pct: cool.levelPct,
    powered: isPowered,
    captures_ok: captures.length,
    captures_missing: missing.length,
    capture_median_ms: fmt(lat.median, 0),
    capture_p95_ms: fmt(lat.p95, 0),
    cpu_mean_pct: fmt(cpuMean),
    cpu_p95_pct: fmt(cpu.p95),
    pss_start_kb: pss[0] ?? '',
    pss_peak_kb: pss.length ? Math.max(...pss) : '',
    pss_end_kb: pss.at(-1) ?? '',
    bat_temp_start_c: temps[0] ?? '',
    bat_temp_end_c: temps.at(-1) ?? '',
    bat_temp_max_c: temps.length ? Math.max(...temps) : '',
    cpu_temp_max_c: fmt(Math.max(...slow.map((r) => r.cpu_temp_c).filter(Number.isFinite))),
    thermal_status_max: Math.max(...slow.map((r) => r.thermal_status).filter(Number.isFinite)),
    // Charging over USB makes the charge drop meaningless (spec: use wireless adb, no charging).
    charge_used_uah: !isPowered && charges.length > 1 ? charges[0] - charges.at(-1) : '',
    alive_at_end: alive,
    exit_reason: exit ? exit.reason : '',
    memory_limiter: exit ? /MemoryLimiter/i.test(exit.description) : false,
    left_foreground_at_s: leftForegroundAt === null ? '' : fmt(leftForegroundAt),
    // Valid only if the camera screen stayed in front, the app survived and every capture saved.
    valid: leftForegroundAt === null && alive && captures.length === steps && missing.length === 0,
  };
  summaries.push(row);
  writeCsv(path.join(outDir, `${base}_runs.csv`), Object.keys(summaries[0]), summaries);
  console.log(`  run ${run}:`, JSON.stringify(row));

  if (!keepPhotos) {
    const paths = captures.map((c) => c.path).filter((p) => isBenchPhotoPath(p, app.pkg));
    for (let i = 0; i < paths.length; i += 20) sh(`rm -f ${paths.slice(i, i + 20).join(' ')}`);
  }
  if (run < runs) await sleep(cooldownS * 1000);
}

console.log(`\nWrote ${path.join(outDir, base)}_runs.csv and per-run _1s/_5s series`);
if (summaries.some((r) => r.powered)) {
  console.log('Note: phone was charging; charge_used_uah left blank and temperatures include charging heat.');
}
