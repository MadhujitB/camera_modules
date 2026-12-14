import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstEvent, parseAmStart, parseBench } from '../lib/parse.mjs';
import { median, percentile, stdDev, summarize } from '../lib/stats.mjs';

// Captured from the Galaxy M21 (SM-M215F, Android 12).
const AM_START = `Starting: Intent { cmp=com.rd.cameramodules.android/.MainActivity }
Status: ok
LaunchState: COLD
Activity: com.rd.cameramodules.android/.MainActivity
TotalTime: 2470
WaitTime: 2480
Complete`;

const LOGCAT = `--------- beginning of main
12-11 18:26:55.462  1377  1377 I BENCH   : event=app_start t=2083250866
12-11 18:26:58.678  1377  1377 I BENCH   : event=preview_ready t=2083254082
12-11 18:26:59.591  1377  1377 I BENCH   : event=shutter_tap t=2083254995 id=1
12-11 18:27:00.224  1377  1612 I BENCH   : event=file_saved t=2083255623 id=1 w=4000 h=3000 bytes=3632951 path=/storage/emulated/0/Android/data/x/files/bench_1.jpg
12-11 18:27:01.000  1377  1377 I OtherTag: not a bench line`;

test('parseAmStart reads status and timings', () => {
  assert.deepEqual(parseAmStart(AM_START), { status: 'ok', thisTime: null, totalTime: 2470, waitTime: 2480 });
});

test('parseAmStart returns nulls for unrelated text', () => {
  assert.deepEqual(parseAmStart('Error: Activity class does not exist.'), {
    status: null, thisTime: null, totalTime: null, waitTime: null,
  });
});

test('parseBench extracts events in order with numeric conversion', () => {
  const ev = parseBench(LOGCAT);
  assert.equal(ev.length, 4);
  assert.deepEqual(ev.map((e) => e.event), ['app_start', 'preview_ready', 'shutter_tap', 'file_saved']);
  assert.equal(ev[3].w, 4000);
  assert.equal(ev[3].bytes, 3632951);
  assert.equal(ev[3].path, '/storage/emulated/0/Android/data/x/files/bench_1.jpg');
  assert.equal(firstEvent(ev, 'preview_ready').t - firstEvent(ev, 'app_start').t, 3216);
});

test('parseBench ignores lines without event or timestamp', () => {
  assert.deepEqual(parseBench('I BENCH   : hello\nI BENCH   : event=x'), []);
});

test('percentile interpolates and handles edge cases', () => {
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentile([10], 95), 10);
  assert.ok(Number.isNaN(percentile([], 50)));
  assert.equal(percentile([1, 2, 3, 4, 5], 100), 5);
});

test('p95 of 1..100 is 95.05', () => {
  const v = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.ok(Math.abs(percentile(v, 95) - 95.05) < 1e-9);
});

test('stdDev uses sample variance', () => {
  assert.ok(Math.abs(stdDev([2, 4, 4, 4, 5, 5, 7, 9]) - 2.138) < 0.001);
  assert.equal(stdDev([5]), 0);
});

test('summarize ignores non-finite values', () => {
  const s = summarize([1, NaN, 3, Infinity]);
  assert.equal(s.n, 2);
  assert.equal(s.median, 2);
});
