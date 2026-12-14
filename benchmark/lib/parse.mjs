// Parsers for adb / logcat output. Pure functions so they can be unit tested.

/** Parse `am start -W` output. Returns ms values, null when a field is missing. */
export function parseAmStart(text) {
  const num = (name) => {
    const m = new RegExp(`^\\s*${name}:\\s*(\\d+)`, 'mi').exec(text);
    return m ? Number(m[1]) : null;
  };
  const status = /^\s*Status:\s*(\w+)/mi.exec(text)?.[1] ?? null;
  return {
    status,
    thisTime: num('ThisTime'),
    totalTime: num('TotalTime'),
    waitTime: num('WaitTime'),
  };
}

/**
 * Parse BENCH lines from `logcat -d` output (docs/BENCHMARK_SPEC.md section 6).
 * Returns [{event, t, ...extras}] in log order. Numeric values are converted to numbers.
 */
export function parseBench(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /\bBENCH\s*:\s*(event=.*)$/.exec(line);
    if (!m) continue;
    const obj = {};
    // path= may contain no spaces (app-specific dir), so a simple split is safe.
    for (const pair of m[1].trim().split(/\s+/)) {
      const i = pair.indexOf('=');
      if (i < 0) continue;
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      obj[k] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    }
    if (obj.event && typeof obj.t === 'number') events.push(obj);
  }
  return events;
}

/**
 * Pairs shutter_tap and file_saved events by capture id, regardless of log order
 * (they are logged from different threads). Returns:
 *   captures: [{id, latency_ms, w, h, bytes, path}] sorted by id
 *   missing:  ids that were tapped but never saved
 *   orphans:  ids saved without a matching tap
 */
export function pairCaptures(events) {
  const taps = new Map();
  const saves = new Map();
  for (const e of events) {
    if (typeof e.id !== 'number') continue;
    if (e.event === 'shutter_tap' && !taps.has(e.id)) taps.set(e.id, e);
    if (e.event === 'file_saved' && !saves.has(e.id)) saves.set(e.id, e);
  }
  const captures = [];
  const missing = [];
  for (const [id, tap] of taps) {
    const save = saves.get(id);
    if (!save) {
      missing.push(id);
      continue;
    }
    captures.push({ id, latency_ms: save.t - tap.t, w: save.w, h: save.h, bytes: save.bytes, path: save.path });
  }
  const orphans = [...saves.keys()].filter((id) => !taps.has(id));
  const byNum = (a, b) => a - b;
  return {
    captures: captures.sort((a, b) => a.id - b.id),
    missing: missing.sort(byNum),
    orphans: orphans.sort(byNum),
  };
}

/** Centre of the first uiautomator node whose content-desc or text equals label, or null. */
export function findNodeCenter(xml, label) {
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const node = m[0];
    const desc = /content-desc="([^"]*)"/.exec(node)?.[1];
    const text = /\btext="([^"]*)"/.exec(node)?.[1];
    if (desc !== label && text !== label) continue;
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (!b) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
  }
  return null;
}

/** True when path is a benchmark photo inside the app's own folder (safe to delete). */
export function isBenchPhotoPath(path, pkg) {
  const dir = `/storage/emulated/0/Android/data/${pkg}/files/`;
  return typeof path === 'string' && path.startsWith(dir) && /^bench_\d+\.jpg$/.test(path.slice(dir.length));
}

/**
 * One line from the on-device sampler loop (see sustained.mjs):
 *   "S <uptime_s> <utime_ticks> <stime_ticks> <bat_temp_tenths_c> <charge_counter_uah>"
 *   "S <uptime_s> DEAD"  when the process no longer exists.
 */
export function parseSampleLine(line) {
  const p = line.trim().split(/\s+/);
  if (p[0] !== 'S' || p.length < 3) return null;
  const uptime = Number(p[1]);
  if (!Number.isFinite(uptime)) return null;
  if (p[2] === 'DEAD') return { uptime, dead: true };
  const [utime, stime, temp, charge] = p.slice(2, 6).map(Number);
  if (![utime, stime].every(Number.isFinite)) return null;
  return {
    uptime,
    dead: false,
    cpuTicks: utime + stime,
    batTempC: Number.isFinite(temp) ? temp / 10 : NaN,
    chargeUah: Number.isFinite(charge) ? charge : NaN,
  };
}

/** Process CPU % (100 = one full core) between two samples. */
export function cpuPercent(prev, cur, clkTck = 100) {
  const dt = cur.uptime - prev.uptime;
  if (!(dt > 0) || prev.dead || cur.dead) return NaN;
  return ((cur.cpuTicks - prev.cpuTicks) / clkTck / dt) * 100;
}

/** TOTAL PSS in KB from `dumpsys meminfo <pkg>`, or NaN. */
export function parseMeminfoPss(text) {
  const m = /TOTAL PSS:\s*(\d+)/.exec(text) ?? /^\s*TOTAL:?\s+(\d+)/m.exec(text);
  return m ? Number(m[1]) : NaN;
}

/**
 * Thermal status and hottest CPU / skin sensor from `dumpsys thermalservice`.
 * Only the "Cached temperatures" block is read (HAL temperature types: 0 CPU, 3 SKIN).
 * Samsung reports the SoC as type 0 "AP".
 */
export function parseThermal(text) {
  const status = Number(/Thermal Status:\s*(\d+)/.exec(text)?.[1]);
  const cached = text.split(/Cached temperatures:/)[1]?.split(/\n\S/)[0] ?? '';
  let cpu = NaN;
  let skin = NaN;
  for (const m of cached.matchAll(/mValue=([\d.]+), mType=(\d+)/g)) {
    const v = Number(m[1]);
    const type = Number(m[2]);
    if (type === 0 && !(v <= cpu)) cpu = v;
    if (type === 3 && !(v <= skin)) skin = v;
  }
  return { status: Number.isFinite(status) ? status : NaN, cpuC: cpu, skinC: skin };
}

/** Entries from `dumpsys activity exit-info <pkg>`: [{timestamp, pid, reason, description}]. */
export function parseExitInfo(text) {
  const out = [];
  for (const block of text.split(/ApplicationExitInfo #\d+:/).slice(1)) {
    const field = (k) => new RegExp(`^\\s*${k}=(.*)$`, 'm').exec(block)?.[1]?.trim() ?? '';
    out.push({
      timestamp: field('timestamp'),
      pid: Number(field('pid')),
      reason: field('reason'),
      description: field('description'),
    });
  }
  return out;
}

/** "0ms=0 1ms=2 ... 1000ms=0" -> [{ms, count}] (bucket lower bounds). */
export function parseHistogram(line) {
  const out = [];
  for (const m of (line ?? '').matchAll(/(\d+)ms=(\d+)/g)) out.push({ ms: Number(m[1]), count: Number(m[2]) });
  return out;
}

/** Percentile of a bucketed histogram, using bucket lower bounds. NaN when empty. */
export function histogramPercentile(hist, p) {
  const total = hist.reduce((a, b) => a + b.count, 0);
  if (!total) return NaN;
  const target = (p / 100) * total;
  let seen = 0;
  for (const b of hist) {
    seen += b.count;
    if (seen >= target && b.count > 0) return b.ms;
  }
  return hist.at(-1).ms;
}

/**
 * Per-layer results from `dumpsys SurfaceFlinger --timestats -dump`, keeping only layers whose
 * name contains pkg. SurfaceFlinger writes one section per layer per display refresh rate, so
 * sections for the same layer are merged: frames and drops summed, FPS weighted by frames,
 * present-to-present histograms added together.
 * Returns [{name, totalFrames, droppedFrames, fps, presentToPresent: [{ms, count}], refreshRates}]
 * sorted by totalFrames, highest first.
 */
export function parseLayerTimeStats(text, pkg) {
  const layers = new Map();
  const lines = text.split(/\r?\n/);
  let refresh = null;
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    let m;
    if ((m = /^displayRefreshRate = (\d+) fps/.exec(l))) {
      refresh = Number(m[1]);
      cur = null;
    } else if ((m = /^layerName = (.*)$/.exec(l))) {
      // Drop the "#<id>" suffix so the same layer matches across sections.
      const name = m[1].replace(/#\d+$/, '').trim();
      if (!name.includes(pkg)) {
        cur = null;
        continue;
      }
      cur = layers.get(name);
      if (!cur) {
        cur = { name, totalFrames: 0, droppedFrames: 0, fpsWeighted: 0, presentToPresent: [], refreshRates: [] };
        layers.set(name, cur);
      }
      cur.section = { frames: 0 };
      if (refresh !== null && !cur.refreshRates.includes(refresh)) cur.refreshRates.push(refresh);
    } else if (cur && (m = /^totalFrames = (\d+)/.exec(l))) {
      cur.section.frames = Number(m[1]);
      cur.totalFrames += cur.section.frames;
    } else if (cur && (m = /^droppedFrames = (\d+)/.exec(l))) {
      cur.droppedFrames += Number(m[1]);
    } else if (cur && (m = /^averageFPS = ([\d.]+)/.exec(l))) {
      cur.fpsWeighted += Number(m[1]) * cur.section.frames;
    } else if (cur && /^present2present histogram/.test(l)) {
      for (const b of parseHistogram(lines[i + 1])) {
        const existing = cur.presentToPresent.find((x) => x.ms === b.ms);
        if (existing) existing.count += b.count;
        else cur.presentToPresent.push({ ...b });
      }
    }
  }
  return [...layers.values()]
    .map(({ fpsWeighted, section, ...rest }) => ({
      ...rest,
      fps: rest.totalFrames ? fpsWeighted / rest.totalFrames : NaN,
      presentToPresent: rest.presentToPresent.sort((a, b) => a.ms - b.ms),
    }))
    .sort((a, b) => b.totalFrames - a.totalFrames);
}

/** First event with the given name, or undefined. */
export function firstEvent(events, name) {
  return events.find((e) => e.event === name);
}
