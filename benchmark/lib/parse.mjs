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

/** First event with the given name, or undefined. */
export function firstEvent(events, name) {
  return events.find((e) => e.event === name);
}
