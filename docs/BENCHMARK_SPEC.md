# Camera Framework Benchmark Spec

Contract shared by `AndroidCamera`, `FlutterCamera`, `ReactNativeCamera` and the harness in `benchmark/`.
All three apps must implement this exactly. Deviations go in the "Known differences" section.

## 1. Scope

- Platform: Android only.
- Devices: Samsung Galaxy M21 (Android 12, low-end), Google Pixel 8 (Android 17, stable).
- Libraries: CameraX (native), Flutter `camera` plugin, `react-native-vision-camera`.
- Out of scope: app size, build time, video, iOS.

## 2. App identity

| App | Package / applicationId |
|---|---|
| AndroidCamera | `com.rd.cameramodules.android` |
| FlutterCamera | `com.rd.cameramodules.flutter` |
| ReactNativeCamera | `com.rd.cameramodules.reactnative` |

## 3. SDK levels (identical in all apps)

| Setting | Value |
|---|---|
| minSdk | 31 (M21 runs Android 12 = API 31) |
| targetSdk | 36 (raise only if all three toolchains support the same value) |
| compileSdk | 36 |

Note: Pixel 8 runs API 37. Apps target 36 on purpose so the Android 17 targetSdk behavior changes do not apply to only one app.

## 4. UI layout

### 4.1 App flow (identical in all three apps)

```
App icon → Photos screen (landing)
             ├─ Title "Photos" + photo count
             ├─ Horizontal strip of square thumbnails (120 dp), newest first, decoded at thumbnail size
             ├─ "No photos yet" when empty
             ├─ Tap thumbnail → full-screen photo with "resolution · size · time" line; Back returns
             └─ "Open Camera" button, full width, bottom → Camera screen; Back returns and the strip refreshes
```

Only the Camera screen is benchmarked. The harness launches it directly, skipping the Photos screen:
- Native: `am start -W -n com.rd.cameramodules.android/.MainActivity` (exported activity).
- Flutter / React Native: launch parameter that opens the camera route first (defined in Tasks 5/6). The framework still starts up fully, so cold start stays comparable.

### 4.2 Camera screen

- Portrait locked, full-screen camera preview.
- One circular shutter button, 72 dp diameter, bottom center, 48 dp above the bottom edge (above the navigation bar inset).
- No other controls, overlays, text or animations. A permission prompt appears only on first install.
- The shutter has the accessibility label `Shutter` (Android `contentDescription`, Flutter `Semantics(label:)`, React Native `accessibilityLabel`). The harness finds it once per run with `uiautomator dump`, before any measurement starts, and taps its centre.

## 5. Locked capture configuration

| Setting | Value |
|---|---|
| Lens | Back, default |
| Format | JPEG |
| Aspect ratio | 4:3 |
| Target resolution | 4000x3000 (12 MP). Verified on the M21 (the first 3264x2448 target resolved to 4000x3000 there). Still to confirm on the Pixel 8 and against Flutter preset behavior in Tasks 5/7 |
| Capture mode | Library default. CameraX has no "balanced" mode; its default is `CAPTURE_MODE_MINIMIZE_LATENCY`, and the Flutter and VisionCamera Android layers sit on CameraX defaults. Do not set a different mode in any app |
| JPEG quality | 95 where configurable, otherwise library default (record it) |
| Frame rate | Fixed 30-30 fps. Native: CameraX `Preview.Builder.setTargetFrameRate(Range(30, 30))`. Flutter: `camera` plugin fps setting. React Native: VisionCamera `fps={30}`. Both phones' back cameras list 30-30 as supported. Without it, CameraX used 15-30 and the M21 preview ran at about 25 fps in room light |
| Flash | Off |
| Orientation | Portrait locked |
| Output | App-specific external files dir, file name `bench_<epochMillis>.jpg` |

The real output width and height must be logged in `file_saved`.

## 6. BENCH log events

Logcat tag: `BENCH`. Priority: Info. One line per event, `key=value` pairs separated by spaces:

```
BENCH event=<name> t=<uptimeMillis> [extra=...]
```

`t` is `SystemClock.elapsedRealtime()` in milliseconds (same clock across all three apps). In Dart and JS, call a tiny native method, or read the same clock via the platform. Do not use `DateTime.now()` or `Date.now()`.

| Event | When | Extra fields |
|---|---|---|
| `app_start` | First point app code runs (native `Application.onCreate`, or the earliest native hook in Flutter/RN) | none |
| `activity_start` | Every time the main screen becomes visible (native `onStart`, or the equivalent lifecycle callback in Flutter/RN). Baseline for warm starts | none |
| `preview_ready` | Preview is streaming and visible. Emitted again after every `activity_start` once frames flow, so warm starts can be measured | none |
| `shutter_tap` | Shutter touch event received | `id=<n>` (capture counter) |
| `file_saved` | JPEG fully written to disk | `id=<n> w=<px> h=<px> bytes=<n> path=<p>` |

Rules:
- Logging must be one `Log.i` call per event, off the camera and UI hot path where the framework allows.
- No other `BENCH` lines, except `event=error msg=...`.

## 7. Build rules

- Release builds only: Android `release` with R8, Flutter `--release`, React Native `release` with Hermes.
- All builds signed with the debug key, so they install without a store key.
- `<profileable android:shell="true"/>` in the manifest of all three apps.
- Pin every dependency version. Record versions in `benchmark/results/environment.json`.

## 8. Scenarios and run counts

| Scenario | Procedure | Runs per app per device |
|---|---|---|
| Cold start | Force stop, `am start -W`, wait for `preview_ready`, cooldown 10 s | 30 |
| Warm start | App in background (HOME key), relaunch, wait for `preview_ready`, cooldown 5 s | 30 |
| Capture latency | Preview running, tap shutter, wait for `file_saved`, 2 s gap. First capture of each run discarded | 50 captures x 3 runs |
| Sustained | 5 minutes of preview, one capture every 5 s, metrics sampled every 1 s | 3 |

Reported statistics: median, p95, standard deviation, min, max, sample count.

## 9. Metrics

| Group | Metric | Source |
|---|---|---|
| Startup | `am start -W` TotalTime, time to `preview_ready` | adb, BENCH |
| Capture | `file_saved.t - shutter_tap.t` per capture | BENCH |
| Preview | FPS, dropped frames, frame gaps (median, p95, % even, skips) | SurfaceFlinger per-layer TimeStats (`dumpsys SurfaceFlinger --timestats`) for the app layer that presents the most frames, 30 s with no captures, display refresh fixed at 60 Hz (`benchmark/preview.mjs`) |
| Memory | PSS over time, peak PSS | `dumpsys meminfo` |
| CPU | Process CPU % over time | `/proc/<pid>/stat` |
| Thermal | Battery temp, thermal status | `dumpsys battery`, `dumpsys thermalservice` |
| Battery | Charge counter delta | `dumpsys batterystats`, indicative only |
| Stability | `MemoryLimiter` and crash exit reasons | `ApplicationExitInfo` (`dumpsys activity exit-info`) |

### 9.1 Preview measurement notes

- `dumpsys gfxinfo` is not used: it counts only the app's own UI drawing and reported 0 frames while the native camera preview was streaming.
- `dumpsys SurfaceFlinger --latency <layer>` is not used: on Android 17 it returned only the refresh period, no frame timestamps.
- The display refresh rate is fixed at 60 Hz during the test and restored afterwards. With the Pixel 8 default, the display switched between 30 and 60 Hz while the preview was running, and the switches dropped preview frames (21 of 137 in one 10 s sample), which measures the phone's display policy, not the app.
- Gap buckets for a ~30 fps camera on a 60 Hz display: 32-34 ms is even. 15-17 ms followed by 50-54 ms is jitter (a frame shown one refresh late, the average rate is unchanged). 66 ms or more is a skip (a camera frame never shown). Skips and dropped frames are the stutter measures; even % shows how regular the motion is.
- Run 3 per phone for 30 s each. On the Flutter and React Native apps, check which layer is chosen: it must be the camera preview layer, not the app's UI layer.

## 10. Device preconditions

Checked or applied by the harness before each scenario:

- Airplane mode on, Wi-Fi on only for wireless adb during Sustained runs.
- Screen brightness fixed (manual, 50%), auto-brightness off, screen timeout 30 min.
- Battery saver off, Do Not Disturb on, auto-rotate off.
- Battery level 40-90%. Battery temperature at or below the phone's start limit at the start of each run, otherwise wait (up to 10 min, then the run starts and is flagged `cool_timed_out`):

  | Phone | Start limit | Why |
  |---|---|---|
  | Galaxy M21 | 34 C | Could not cool below 32 C on USB at about 30 C room temperature |
  | Pixel 8 | 37 C | Rose from 32.7 C to 36 C over 25 cold starts and did not drop below 34 C |

  The same limit applies to all three apps on a phone, so comparisons on that phone stay fair. Limits are in `benchmark/lib/device.mjs` and can be overridden with `--max-temp`.
- Android thermal status (`dumpsys thermalservice`, 0 = none) is recorded for every run, outside the measured interval. Runs with status above 0 are flagged in the report, not silently counted.
- No other user apps running (all recent apps cleared).
- Sustained runs use wireless adb with no USB charging.
- First install of each app is launched once manually to grant the camera permission, then force-stopped.

## 11. Known differences

(Filled in during Tasks 5-7.)

- Flutter `camera` exposes only `ResolutionPreset`, not exact sizes. Actual output size is logged and reported.
