import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { startFixtureTutor } from '../tests/native/fixture-tutor.mjs';
const run = promisify(execFile);
import { constants } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin')
  throw new Error(
    'The native course smoke test needs macOS and a window session.',
  );
const root = fileURLToPath(new URL('../', import.meta.url));
const supplied = process.argv.slice(2);
if (supplied.length > 1)
  throw new Error('Usage: npm run test:native [-- <built smoke app>]');
const build = supplied.length
  ? null
  : await mkdtemp(join(tmpdir(), 'melly-smoke-build-'));
try {
  if (build) {
    execFileSync(
      process.execPath,
      [
        'scripts/tauri.mjs',
        'build',
        '--features',
        'native-smoke',
        '--config',
        'src-tauri/tauri.smoke.conf.json',
        '--bundles',
        'app',
      ],
      {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: build },
        stdio: 'inherit',
      },
    );
  }
  const app = supplied.length
    ? resolve(supplied[0])
    : join(build, 'release/bundle/macos/Melly Smoke.app');
  const plist = join(app, 'Contents/Info.plist');
  const identity = execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleIdentifier', plist],
    { encoding: 'utf8' },
  ).trim();
  if (identity !== 'com.melly.desktop.smoke')
    throw new Error('Expected the dedicated Melly Smoke bundle.');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

  const profile = await mkdtemp(join(tmpdir(), 'melly-smoke-'));
  let tutor;
  try {
    tutor = await startFixtureTutor();
    const token = randomBytes(32).toString('hex');
    const reports = [];
    for (const phase of ['first', 'resume']) {
      const { stdout } = await run(
        join(app, 'Contents/MacOS/melly-desktop'),
        [],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 90000,
          killSignal: 'SIGKILL',
          env: {
            ...process.env,
            MELLY_SMOKE_PROFILE: profile,
            MELLY_SMOKE_PHASE: phase,
            MELLY_SMOKE_TOKEN: token,
            MELLY_SMOKE_PORT: String(tutor.port),
            ...(phase === 'resume' && process.env.MELLY_SMOKE_SNAPSHOT
              ? { MELLY_SMOKE_WANT_SNAPSHOT: '1' }
              : {}),
          },
        },
      );
      const line = stdout.split('\n').find((l) => l.startsWith('MELLY_SMOKE '));
      if (!line) throw Error('Native course smoke did not finish ' + phase);
      const report = JSON.parse(line.slice('MELLY_SMOKE '.length));
      if (!report.ok) throw Error(report.error);
      assert.equal(report.phase, phase);
      reports.push(report);
    }
    assert.deepEqual(tutor.tasks, ['lesson']);
    const database = join(profile, 'melly.sqlite3');
    const read = (sql) =>
      execFileSync('/usr/bin/sqlite3', ['-readonly', database, sql], {
        encoding: 'utf8',
      }).trim();
    assert.equal(read('SELECT count(*) FROM project_files'), '5');
    assert.equal(
      read(
        "SELECT count(*) FROM concept_attempts WHERE json_extract(input,'$.firstAnswer')='It speeds up.'",
      ),
      '1',
    );
    assert.equal(
      read(
        "SELECT count(*) FROM concept_attempts WHERE json_extract(input,'$.usedHint')=1 AND json_extract(input,'$.firstAnswer')='4'",
      ),
      '1',
    );
    assert.equal(
      read(
        "SELECT count(*) FROM concept_attempts WHERE json_extract(input,'$.usedHint')=0 AND json_extract(input,'$.firstAnswer')='3'",
      ),
      '1',
    );
    assert.equal(
      read(
        "SELECT count(*) FROM course_lessons WHERE json_extract(state,'$.stage')='complete' AND json_extract(state,'$.dueAt')>0",
      ),
      '1',
    );
    const startup = JSON.parse(
      await readFile(join(profile, 'startup-metric.json'), 'utf8'),
    );
    if (process.env.MELLY_SMOKE_SNAPSHOT)
      await copyFile(
        join(profile, 'library.png'),
        resolve(process.env.MELLY_SMOKE_SNAPSHOT),
        constants.COPYFILE_EXCL,
      );
    console.log(
      JSON.stringify(
        {
          native: 'WKWebView, PDFKit and SQLite',
          inference: 'synthetic loopback HTTP fixture',
          ...startup,
          reports,
        },
        null,
        2,
      ),
    );
  } finally {
    await tutor?.close();
    await rm(profile, { recursive: true, force: true });
  }
} finally {
  if (build) await rm(build, { recursive: true, force: true });
}
