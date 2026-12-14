import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cpuPercent, findNodeCenter, firstEvent, histogramPercentile, isBenchPhotoPath, pairCaptures, parseAmStart,
  parseBench, parseExitInfo, parseHistogram, parseLayerTimeStats, parseMeminfoPss, parseSampleLine, parseThermal,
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

test('parseSampleLine reads live and dead samples', () => {
  assert.deepEqual(parseSampleLine('S 2334763.52 180 110 320 3752700'), {
    uptime: 2334763.52, dead: false, cpuTicks: 290, batTempC: 32, chargeUah: 3752700,
  });
  assert.deepEqual(parseSampleLine('S 2334764.60 DEAD'), { uptime: 2334764.6, dead: true });
  assert.equal(parseSampleLine('garbage'), null);
  assert.equal(parseSampleLine('S x 1 2'), null);
});

test('cpuPercent is percent of one core over the sample gap', () => {
  const a = { uptime: 100, cpuTicks: 1000, dead: false };
  const b = { uptime: 102, cpuTicks: 1150, dead: false };
  assert.equal(cpuPercent(a, b, 100), 75); // 1.5 CPU-seconds in 2 s
  assert.ok(Number.isNaN(cpuPercent(a, { uptime: 103, dead: true }, 100)));
  assert.ok(Number.isNaN(cpuPercent(a, a, 100)));
});

test('parseMeminfoPss reads TOTAL PSS', () => {
  assert.equal(parseMeminfoPss('        TOTAL PSS:    48065            TOTAL RSS:   103251'), 48065);
  assert.ok(Number.isNaN(parseMeminfoPss('No process found for: x')));
});

const THERMAL = `Thermal Status: 1
Cached temperatures:
\tTemperature{mValue=43.3, mType=0, mName=AP, mStatus=0}
\tTemperature{mValue=45.1, mType=0, mName=CPU1, mStatus=0}
\tTemperature{mValue=32.0, mType=2, mName=BAT, mStatus=0}
\tTemperature{mValue=36.5, mType=3, mName=SKIN, mStatus=0}
HAL Ready: true
Current temperatures from HAL:
\tTemperature{mValue=99.0, mType=0, mName=AP, mStatus=0}`;

test('parseThermal takes status and hottest CPU/skin from the cached block only', () => {
  assert.deepEqual(parseThermal(THERMAL), { status: 1, cpuC: 45.1, skinC: 36.5 });
  const none = parseThermal('nothing');
  assert.ok(Number.isNaN(none.status) && Number.isNaN(none.cpuC) && Number.isNaN(none.skinC));
});

test('parseExitInfo reads entries including MemoryLimiter descriptions', () => {
  const text = `    Historical Process Exit for uid=10026
        ApplicationExitInfo #0:
          timestamp=2026-12-14 16:16:19.960
          pid=28657
          reason=10 (USER REQUESTED)
          description=stop com.rd.cameramodules.android due to from pid 633
        ApplicationExitInfo #1:
          timestamp=2026-12-14 15:00:00.000
          pid=111
          reason=3 (LOW MEMORY)
          description=MemoryLimiter: exceeded limit`;
  const e = parseExitInfo(text);
  assert.equal(e.length, 2);
  assert.deepEqual(e[0], {
    timestamp: '2026-12-14 16:16:19.960', pid: 28657, reason: '10 (USER REQUESTED)',
    description: 'stop com.rd.cameramodules.android due to from pid 633',
  });
  assert.match(e[1].description, /MemoryLimiter/);
});

// Trimmed from a Pixel 8 dump while the display switched between 60 and 30 Hz.
const TIMESTATS = `SurfaceFlinger TimeStats:
totalFrames = 296
displayRefreshRate = 60 fps
renderRate = 60 fps
uid = 10174
layerName = 46604f8 SurfaceView[com.rd.cameramodules.android/com.rd.cameramodules.android.MainActivity](BLAST)#11836
packageName = 
totalFrames = 164
droppedFrames = 0
averageFPS = 30.643
present2present histogram is as below:
16ms=29 17ms=3 32ms=2 33ms=103 50ms=25 54ms=1 70ms=1
latch2present histogram is as below:
8ms=29 9ms=128 10ms=7

displayRefreshRate = 30 fps
renderRate = 30 fps
uid = 10174
layerName = 46604f8 SurfaceView[com.rd.cameramodules.android/com.rd.cameramodules.android.MainActivity](BLAST)#11836
totalFrames = 116
droppedFrames = 21
averageFPS = 25.256
present2present histogram is as below:
16ms=1 33ms=93 34ms=1 66ms=3 70ms=17 86ms=1

displayRefreshRate = 60 fps
layerName = 1234 com.android.systemui/StatusBar#5
totalFrames = 999
droppedFrames = 9
averageFPS = 60.0
present2present histogram is as below:
16ms=999`;

test('parseHistogram and histogramPercentile', () => {
  const h = parseHistogram('0ms=0 16ms=2 33ms=6 50ms=2');
  assert.deepEqual(h, [{ ms: 0, count: 0 }, { ms: 16, count: 2 }, { ms: 33, count: 6 }, { ms: 50, count: 2 }]);
  assert.equal(histogramPercentile(h, 50), 33);
  assert.equal(histogramPercentile(h, 95), 50);
  assert.equal(histogramPercentile(h, 10), 16);
  assert.ok(Number.isNaN(histogramPercentile(parseHistogram('0ms=0'), 50)));
});

test('parseLayerTimeStats merges one layer across refresh-rate sections and ignores other apps', () => {
  const layers = parseLayerTimeStats(TIMESTATS, 'com.rd.cameramodules.android');
  assert.equal(layers.length, 1);
  const l = layers[0];
  assert.match(l.name, /^46604f8 SurfaceView\[com\.rd\.cameramodules\.android\//);
  assert.ok(!l.name.endsWith('#11836'));
  assert.equal(l.totalFrames, 280);
  assert.equal(l.droppedFrames, 21);
  assert.ok(Math.abs(l.fps - (30.643 * 164 + 25.256 * 116) / 280) < 1e-9);
  assert.deepEqual(l.refreshRates, [60, 30]);
  // Histograms are added bucket by bucket; latch2present is not mixed in.
  assert.equal(l.presentToPresent.find((b) => b.ms === 33).count, 196);
  assert.equal(l.presentToPresent.find((b) => b.ms === 16).count, 30);
  assert.equal(l.presentToPresent.find((b) => b.ms === 9), undefined);
});

test('parseLayerTimeStats returns nothing when the app has no layers', () => {
  assert.deepEqual(parseLayerTimeStats(TIMESTATS, 'com.example.none'), []);
  assert.deepEqual(parseLayerTimeStats('', 'x'), []);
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
