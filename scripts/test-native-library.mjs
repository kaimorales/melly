import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('The native library smoke test needs macOS and a window session.');
const root = fileURLToPath(new URL('../', import.meta.url));
const supplied = process.argv.slice(2);
if (supplied.length > 1) throw new Error('Usage: npm run test:native [-- <built smoke app>]');
const build = supplied.length ? null : await mkdtemp(join(tmpdir(), 'melly-smoke-build-'));
try {
  if (build) {
    execFileSync(process.execPath, ['scripts/tauri.mjs', 'build', '--features', 'native-smoke',
      '--config', 'src-tauri/tauri.smoke.conf.json', '--bundles', 'app'], {
      cwd: root, env: { ...process.env, CARGO_TARGET_DIR: build }, stdio: 'inherit',
    });
  }
  const app = supplied.length ? resolve(supplied[0]) : join(build, 'release/bundle/macos/Melly Smoke.app');
  const plist = join(app, 'Contents/Info.plist');
  const identity = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], {encoding: 'utf8'}).trim();
  if (identity !== 'com.melly.desktop.smoke') throw new Error('Expected the dedicated Melly Smoke bundle.');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

  const profile = await mkdtemp(join(tmpdir(), 'melly-smoke-'));
  try {
    const output = execFileSync(join(app, 'Contents/MacOS/melly-desktop'), [], {
      cwd: root, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL',
      env: { ...process.env, MELLY_SMOKE_PROFILE: profile, ...(process.env.MELLY_SMOKE_SNAPSHOT ? {MELLY_SMOKE_WANT_SNAPSHOT: '1'} : {}) },
    });
    const report = output.split('\n').find(line => line.startsWith('MELLY_SMOKE '));
    if (!report) throw new Error('The native frontend did not complete the smoke test.');
    const result = JSON.parse(report.slice('MELLY_SMOKE '.length));
    if (!result.ok) throw new Error(result.error);
    if (!result.transcriptPractice) throw new Error('The transcript to map journey did not finish.');
    if (result.samples !== 25) throw new Error('The native search checks did not finish.');
    const persisted = execFileSync('/usr/bin/sqlite3', ['-readonly', join(profile, 'melly.sqlite3'), `
      SELECT (SELECT count(*) FROM study_notes),
             count(*) FROM study_attempts
      WHERE rating='good' AND answer='Two lenses.' AND next_due_at > reviewed_at;`],
    {encoding: 'utf8'}).trim();
    if (persisted !== (result.corpusSize + 1) + '|1') throw new Error('The indexed notes or review did not survive shutdown.');
    const launch = JSON.parse(await readFile(join(profile, 'startup-metric.json'), 'utf8'));
    if (process.env.MELLY_SMOKE_SNAPSHOT) {
      await copyFile(join(profile, 'library.png'), resolve(process.env.MELLY_SMOKE_SNAPSHOT), constants.COPYFILE_EXCL);
    }
    console.log(JSON.stringify({ ...launch, ...result }, null, 2));
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
} finally {
  if (build) await rm(build, { recursive: true, force: true });
}
