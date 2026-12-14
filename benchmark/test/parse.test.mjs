import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findNodeCenter, firstEvent, isBenchPhotoPath, pairCaptures, parseAmStart, parseBench,
} from '../lib/parse.mjs';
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

test('pairCaptures matches by id even when save is logged before tap', () => {
  const r = pairCaptures([
    { event: 'shutter_tap', t: 100, id: 1 },
    { event: 'file_saved', t: 700, id: 2, w: 4000, h: 3000, bytes: 9, path: 'p2' },
    { event: 'file_saved', t: 650, id: 1, w: 4000, h: 3000, bytes: 8, path: 'p1' },
    { event: 'shutter_tap', t: 200, id: 2 },
  ]);
  assert.deepEqual(r.captures.map((c) => [c.id, c.latency_ms]), [[1, 550], [2, 500]]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.orphans, []);
});

test('pairCaptures reports missing saves and orphan saves', () => {
  const r = pairCaptures([
    { event: 'shutter_tap', t: 100, id: 1 },
    { event: 'shutter_tap', t: 200, id: 2 },
    { event: 'file_saved', t: 600, id: 2 },
    { event: 'file_saved', t: 900, id: 7 },
    { event: 'preview_ready', t: 50 },
  ]);
  assert.deepEqual(r.captures.map((c) => c.id), [2]);
  assert.deepEqual(r.missing, [1]);
  assert.deepEqual(r.orphans, [7]);
});

test('pairCaptures keeps the first event when an id is duplicated', () => {
  const r = pairCaptures([
    { event: 'shutter_tap', t: 100, id: 1 },
    { event: 'shutter_tap', t: 150, id: 1 },
    { event: 'file_saved', t: 600, id: 1 },
  ]);
  assert.equal(r.captures[0].latency_ms, 500);
});

const UI_XML = `<hierarchy><node index="0" text="" content-desc="" bounds="[0,0][1080,2340]">
<node index="1" text="" resource-id="" class="android.view.View" content-desc="Shutter" clickable="true" bounds="[486,1893][594,2001]" />
<node index="2" text="OPEN CAMERA" content-desc="" bounds="[42,2025][1038,2131]" /></node></hierarchy>`;

test('findNodeCenter finds the shutter by content-desc', () => {
  assert.deepEqual(findNodeCenter(UI_XML, 'Shutter'), { x: 540, y: 1947 });
});

test('findNodeCenter also matches text, and returns null when absent', () => {
  assert.deepEqual(findNodeCenter(UI_XML, 'OPEN CAMERA'), { x: 540, y: 2078 });
  assert.equal(findNodeCenter(UI_XML, 'Gallery'), null);
  assert.equal(findNodeCenter('', 'Shutter'), null);
});

test('isBenchPhotoPath only allows bench photos in the app folder', () => {
  const pkg = 'com.rd.cameramodules.android';
  const dir = `/storage/emulated/0/Android/data/${pkg}/files/`;
  assert.equal(isBenchPhotoPath(`${dir}bench_1796993819593.jpg`, pkg), true);
  assert.equal(isBenchPhotoPath(`${dir}other.jpg`, pkg), false);
  assert.equal(isBenchPhotoPath(`${dir}sub/bench_1.jpg`, pkg), false);
  assert.equal(isBenchPhotoPath(`${dir}bench_1.jpg; rm -rf /`, pkg), false);
  assert.equal(isBenchPhotoPath(`/storage/emulated/0/DCIM/bench_1.jpg`, pkg), false);
  assert.equal(isBenchPhotoPath(undefined, pkg), false);
});
