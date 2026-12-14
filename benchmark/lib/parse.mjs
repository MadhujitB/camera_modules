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

/** First event with the given name, or undefined. */
export function firstEvent(events, name) {
  return events.find((e) => e.event === name);
}
