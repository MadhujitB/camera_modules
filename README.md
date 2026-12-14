# Camera Modules: Android Native vs Flutter vs React Native

The same minimal camera app built three ways, to compare their performance on real Android phones:

| Folder | Stack | Status |
|---|---|---|
| `AndroidCamera/` | Kotlin + CameraX | Done. Reference app, measured on both phones |
| `FlutterCamera/` | Dart + official `camera` plugin | Not started |
| `ReactNativeCamera/` | TypeScript + `react-native-vision-camera` | Not started |

On Android all three use CameraX underneath, so the comparison measures the cost of each framework layer rather than different camera engines.

The full contract all three apps follow (screens, capture settings, log events, run counts, test conditions) is in [`docs/BENCHMARK_SPEC.md`](docs/BENCHMARK_SPEC.md).

## What the app does

- **Photos screen** (launcher): a horizontal strip of thumbnails, newest first. Tap one to view it full screen with its resolution, size and time. An **Open Camera** button at the bottom.
- **Camera screen**: full-screen preview and a shutter button. Photos are 4000x3000 JPEGs saved to the app's own storage (`Android/data/<package>/files/`), so they do not appear in the Gallery.

Only the camera screen is measured. The benchmark launches it directly.

## What is measured

| Group | Metric |
|---|---|
| Startup | Cold and warm start: launch to camera preview streaming |
| Capture | Shutter tap to JPEG saved |
| Sustained (5 min, a photo every 5 s) | App CPU, memory (PSS), battery temperature, thermal status, battery drain, app kills (including Android 17 `MemoryLimiter`) |
| Preview (30 s, no photos) | Frame rate, dropped frames, frame gaps, from SurfaceFlinger per-layer stats (`benchmark/preview.mjs`) |

Each app logs `BENCH` events to logcat (`app_start`, `activity_start`, `preview_ready`, `shutter_tap`, `file_saved`), and the harness reads them together with `adb` data.

## Test phones

| Phone | Android | Role |
|---|---|---|
| Samsung Galaxy M21 (Exynos 9611) | 12 (API 31) | Low end |
| Google Pixel 8 (Tensor G3) | 17 (API 37) | Flagship |

## Native reference results

Release build. Medians, with p95 in brackets.

| Measure | Galaxy M21 | Pixel 8 |
|---|---|---|
| Cold start, launch to preview (30 runs) | 817 ms (870) | 294 ms (313) |
| Warm start, relaunch to preview (30 runs) | 689 ms (715) | 250 ms (265) |
| Photo save time (150 photos) | 651 ms (691) | 148 ms (176) |
| App CPU, sustained session (3 runs) | about 16% of one core | 12.6-15.8% of one core |
| Memory (PSS) peak, sustained session | about 50 MB | about 62 MB |
| Throttling or app kills | None | None |
| Preview frame rate (3 x 30 s, display at 60 Hz) | not measured yet | 30.1 fps |
| Preview frames dropped | not measured yet | 1.07% (29 of 2705) |

Notes:
- Pixel 8 capture has 147 photos, not 150: three taps in a row did not reach the app, probably because of a notification banner.
- One Pixel 8 sustained run was interrupted when the camera screen left the foreground and was replaced by a rerun. The harness now detects and flags this.
- The Pixel 8 CPU temperature sensor reported a constant 68 C, so battery temperature and thermal status are used as the heat measures on that phone.

## Requirements

- Android Studio (its bundled JDK is used for Gradle builds)
- Android SDK with platform 36
- Node.js 22 or later (for the benchmark harness; no npm packages needed)
- A phone with USB debugging enabled

`adb` is in `%LOCALAPPDATA%\Android\Sdk\platform-tools`. The harness finds it there; to use it yourself in PowerShell:

```powershell
$env:Path += ";$env:LOCALAPPDATA\Android\Sdk\platform-tools"
adb devices
```

## Build and install the native app

From Android Studio: open the `AndroidCamera` folder, set **Build > Select Build Variant** to **release**, and press **Run**. Always benchmark the release build; debug builds skip R8 and run slower.

From the command line:

```powershell
cd AndroidCamera
.\gradlew.bat :app:testDebugUnitTest :app:assembleRelease
adb install -r app\build\outputs\apk\release\app-release.apk
```

The release build is signed with the debug key so it installs without a store key.

`AndroidCamera/gradle.properties` points Gradle at `C:\Program Files\Android\Android Studio\jbr`. If Android Studio is installed elsewhere, change that path or move both `org.gradle.java.*` lines into your own `%USERPROFILE%\.gradle\gradle.properties`.

## Run the benchmark

Open the app once after installing to grant the camera permission. Then, with one phone connected and unlocked:

```powershell
node benchmark/env-check.mjs                                  # tools and phone details
node benchmark/startup.mjs   --app android --mode cold        # 30 cold starts
node benchmark/startup.mjs   --app android --mode warm        # 30 warm starts
node benchmark/capture.mjs   --app android                    # 3 runs x 50 photos
node benchmark/sustained.mjs --app android --serial <ip>:5555 # 3 x 5 min, over Wi-Fi, unplugged
```

Useful options:

| Option | Meaning |
|---|---|
| `--runs <n>` | Number of runs |
| `--serial <id>` | Phone to use, when more than one is connected |
| `--out <dir>` | Output folder (default `benchmark/results/`) |
| `--max-temp <C>` | Start-temperature limit. Defaults: Galaxy M21 34 C, Pixel 8 37 C |
| `--keep-photos` | Keep the test photos (deleted by default) |

Before each run the harness waits for the phone to cool below its limit and checks that the screen is on and unlocked. Results are written to CSV after every run, so an interrupted test keeps what it finished.

For the sustained test, run over Wi-Fi with the cable unplugged, otherwise charging distorts the battery and temperature figures:

```powershell
adb tcpip 5555
adb connect <phone-ip>:5555
# unplug the cable, run sustained.mjs with --serial <phone-ip>:5555, then:
adb -s <phone-ip>:5555 usb
```

For consistent results: release build, fixed screen brightness, battery saver off, Do Not Disturb on, and no touching the phone during a run. See section 10 of the spec.

Harness unit tests:

```powershell
cd benchmark
npm test
```

## Repository layout

```
AndroidCamera/       Native app (Gradle project)
FlutterCamera/       Flutter app (to do)
ReactNativeCamera/   React Native app (to do)
benchmark/           Node.js harness: env-check, startup, capture, sustained, lib/, test/
docs/                BENCHMARK_SPEC.md
```

`benchmark/results/` (raw CSVs, logs, screenshots) is kept local and not committed.
