// Descriptive statistics used in reports (docs/BENCHMARK_SPEC.md section 8).

function sorted(values) {
  return values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
}

/** Linear-interpolated percentile, p in [0, 100]. Returns NaN for empty input. */
export function percentile(values, p) {
  const s = sorted(values);
  if (!s.length) return NaN;
  if (s.length === 1) return s[0];
  const rank = (p / 100) * (s.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return s[lo] + (s[hi] - s[lo]) * (rank - lo);
}

export const median = (values) => percentile(values, 50);

/** Sample standard deviation (n-1). Returns 0 for fewer than 2 values. */
export function stdDev(values) {
  const s = sorted(values);
  if (s.length < 2) return 0;
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const variance = s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1);
  return Math.sqrt(variance);
}

export function summarize(values) {
  const s = sorted(values);
  return {
    n: s.length,
    median: median(s),
    p95: percentile(s, 95),
    std: stdDev(s),
    min: s[0] ?? NaN,
    max: s[s.length - 1] ?? NaN,
  };
}
