// Live BENCH event stream from `adb logcat`, so the harness does not poll the device
// (polling with repeated adb calls adds CPU load on the phone during measurement).
import { spawn } from 'node:child_process';
import { parseBench } from './parse.mjs';

export function openBenchStream(adbPath, serial) {
  const child = spawn(adbPath, ['-s', serial, 'logcat', '-s', 'BENCH:I'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const events = [];
  const waiters = new Set();
  let buffer = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) {
      for (const ev of parseBench(line)) {
        events.push(ev);
        for (const w of [...waiters]) {
          if (w.pred(ev)) {
            waiters.delete(w);
            clearTimeout(w.timer);
            w.resolve(ev);
          }
        }
      }
    }
  });

  return {
    events,
    /** Resolves with the first event (already received or future) matching pred, or null on timeout. */
    waitFor(pred, timeoutMs) {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve) => {
        const w = { pred, resolve };
        w.timer = setTimeout(() => {
          waiters.delete(w);
          resolve(null);
        }, timeoutMs);
        waiters.add(w);
      });
    },
    close() {
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve(null);
      }
      waiters.clear();
      child.kill();
    },
  };
}
