#!/usr/bin/env node
// Environment check for the camera benchmark.
// Usage: node benchmark/env-check.mjs [--json] [--expect <n>]
//   --expect <n>  number of authorized devices required (default 1)
// Exit code is non-zero if a required tool or device is missing.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAdb, getprop, listDevices, run } from './lib/adb.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const expectIdx = args.indexOf('--expect');
const expected = expectIdx >= 0 ? Number(args[expectIdx + 1]) : 1;

const problems = [];

function firstLine(s) {
  return (s ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
}

function androidStudioJava() {
  const c = ['C:\\Program Files\\Android\\Android Studio\\jbr\\bin\\java.exe'];
  return c.find((p) => existsSync(p)) ?? null;
}

// ---- Tools ----
const adbPath = findAdb();
const tools = [];

function addTool(name, version, required = true, note = '') {
  tools.push({ name, version: version || 'MISSING', note });
  if (required && !version) problems.push(`Tool missing: ${name}`);
}

addTool('adb', adbPath ? firstLine(run(adbPath, ['version']).out) + ` (${adbPath})` : null);
addTool('node', process.version);

const flutter = run('flutter', ['--version'], { shell: true });
addTool('flutter', flutter.ok ? (flutter.out.split(/\r?\n/).find((l) => /^Flutter\s+\d/.test(l)) ?? firstLine(flutter.out)) : null);

const npm = run('npm', ['--version'], { shell: true });
addTool('npm', npm.ok ? firstLine(npm.out) : null);

const git = run('git', ['--version']);
addTool('git', git.ok ? firstLine(git.out) : null);

const jbr = androidStudioJava();
addTool('java (Android Studio JBR)', jbr ? firstLine(run(jbr, ['-version']).out) : null);

const defaultJava = run('java', ['-version']);
tools.push({
  name: 'java (PATH default)',
  version: defaultJava.ok || defaultJava.out ? firstLine(defaultJava.out) : 'MISSING',
  note: 'Gradle builds should use the JBR above (JAVA_HOME)',
});

// ---- Devices ----
const devices = [];
if (adbPath) {
  const listed = listDevices(adbPath);
  for (const d of listed) {
    if (d.state !== 'device') {
      problems.push(`Device ${d.serial} is "${d.state}" (needs to be authorized "device")`);
      devices.push({ serial: d.serial, state: d.state });
      continue;
    }
    const p = (k) => getprop(adbPath, d.serial, k);
    const battery = run(adbPath, ['-s', d.serial, 'shell', 'dumpsys battery']).out;
    const level = /level:\s*(\d+)/.exec(battery)?.[1] ?? '?';
    const temp = /temperature:\s*(\d+)/.exec(battery)?.[1];
    devices.push({
      serial: d.serial,
      state: d.state,
      model: p('ro.product.model'),
      manufacturer: p('ro.product.manufacturer'),
      android: p('ro.build.version.release'),
      api: p('ro.build.version.sdk'),
      build: p('ro.build.display.id'),
      patch: p('ro.build.version.security_patch'),
      soc: p('ro.soc.model') || p('ro.board.platform') || p('ro.hardware'),
      abi: p('ro.product.cpu.abi'),
      batteryPct: level,
      batteryTempC: temp ? (Number(temp) / 10).toFixed(1) : '?',
    });
  }
  const ready = devices.filter((d) => d.state === 'device').length;
  if (ready < expected) problems.push(`Expected ${expected} authorized device(s), found ${ready}`);
}

// ---- Output ----
const result = { generatedAt: new Date().toISOString(), tools, devices, problems };

const outDir = path.join(here, 'results');
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'environment.json'), JSON.stringify(result, null, 2));

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('\nTOOLS');
  console.table(tools.map((t) => ({ tool: t.name, version: t.version })));
  console.log('DEVICES');
  if (devices.length) {
    console.table(devices.map(({ serial, ...rest }) => ({ serial, ...rest })));
  } else {
    console.log('  (none)');
  }
  if (problems.length) {
    console.log('\nPROBLEMS');
    for (const p of problems) console.log(`  - ${p}`);
  } else {
    console.log('\nAll checks passed.');
  }
}
process.exit(problems.length ? 1 : 0);
