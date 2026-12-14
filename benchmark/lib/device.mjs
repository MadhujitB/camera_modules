// Device helpers shared by the scenario scripts.
import { adb, findAdb, getprop, listDevices, shell } from './adb.mjs';
import { appendFileSync, writeFileSync } from 'node:fs';
import { findNodeCenter, parseThermal } from './parse.mjs';

/**
 * Start-temperature limit per phone model (docs/BENCHMARK_SPEC.md section 10).
 * The same limit applies to all three apps on a phone, so comparisons on that phone stay fair.
 */
const MAX_START_TEMP_C = { Pixel8: 37 };
export const DEFAULT_MAX_START_TEMP_C = 34;

export function maxStartTemp(dev, override) {
  const v = Number(override);
  if (override !== undefined && Number.isFinite(v)) return v;
  return MAX_START_TEMP_C[dev.model] ?? DEFAULT_MAX_START_TEMP_C;
}

/** Android thermal status (0 none ... 6 shutdown), read outside the measured window. */
export function thermalStatus(dev) {
  return parseThermal(shell(dev.adbPath, dev.serial, 'dumpsys thermalservice').out).status;
}

/**
 * CSV writer that appends one row at a time, so an interrupted scenario keeps the runs it finished.
 * Starts a fresh file (header only) when created.
 */
export function csvWriter(file, cols) {
  writeFileSync(file, cols.join(',') + '\n');
  return (row) => appendFileSync(file, cols.map((c) => row[c] ?? '').join(',') + '\n');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolves adb and the target device (from --serial or the only connected device). */
export function connect(serialArg) {
  const adbPath = findAdb();
  if (!adbPath) throw new Error('adb not found');
  let serial = serialArg;
  if (!serial) {
    const ready = listDevices(adbPath).filter((d) => d.state === 'device');
    if (ready.length !== 1) throw new Error(`Pass --serial (found ${ready.length} ready devices)`);
    serial = ready[0].serial;
  }
  const model = getprop(adbPath, serial, 'ro.product.model').replace(/\s+/g, '');
  return { adbPath, serial, model };
}

export function battery(dev) {
  const out = shell(dev.adbPath, dev.serial, 'dumpsys battery').out;
  const level = Number(/level:\s*(\d+)/.exec(out)?.[1]);
  const temp = Number(/temperature:\s*(\d+)/.exec(out)?.[1]);
  return { levelPct: level, tempC: Number.isFinite(temp) ? temp / 10 : NaN };
}

/** Waits until battery temperature is at or below maxC (spec section 10). */
export async function waitForCool(dev, maxC = DEFAULT_MAX_START_TEMP_C, maxWaitS = 600) {
  const start = Date.now();
  for (;;) {
    const b = battery(dev);
    const waitedS = Math.round((Date.now() - start) / 1000);
    if (!(b.tempC > maxC)) return { ...b, waitedS, timedOut: false };
    if (waitedS >= maxWaitS) return { ...b, waitedS, timedOut: true };
    console.log(`  waiting to cool: ${b.tempC} C > ${maxC} C`);
    await sleep(15000);
  }
}

/** Finds a view's centre by accessibility label, using uiautomator (call before measuring). */
export async function locate(dev, label, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    const xml = shell(dev.adbPath, dev.serial, 'uiautomator dump /sdcard/bench_ui.xml >/dev/null && cat /sdcard/bench_ui.xml').out;
    const c = findNodeCenter(xml, label);
    if (c) return c;
    await sleep(1000);
  }
  return null;
}

/**
 * Wakes the screen and dismisses a non-secure lock screen. Throws if the phone is still
 * locked (PIN/pattern locks cannot be dismissed over adb), because the camera does not open
 * behind the lock screen.
 */
export async function ensureAwake(dev) {
  const sh = (c) => shell(dev.adbPath, dev.serial, c).out;
  sh('input keyevent KEYCODE_WAKEUP');
  await sleep(500);
  sh('wm dismiss-keyguard');
  await sleep(1000);
  const awake = /mWakefulness=Awake/.test(sh('dumpsys power'));
  const locked = /isKeyguardShowing=true/.test(sh('dumpsys window'));
  if (!awake || locked) {
    throw new Error(
      `Phone ${dev.model} is ${awake ? 'locked' : 'asleep'}. Unlock it and keep the screen on ` +
        '(spec section 10: screen timeout 30 min, or Developer options > Stay awake while charging).',
    );
  }
}

export function tap(dev, point) {
  shell(dev.adbPath, dev.serial, `input tap ${point.x} ${point.y}`);
}

export function clearLog(dev) {
  adb(dev.adbPath, dev.serial, ['logcat', '-c']);
}
