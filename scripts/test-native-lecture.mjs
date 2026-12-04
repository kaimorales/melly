import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'darwin') throw new Error('This smoke test requires macOS 26 or later.');
const dir = await mkdtemp(join(tmpdir(), 'melly-speech-'));
try {
  const audio = join(dir, 'orbit.aiff');
  const runner = join(dir, 'lecture-smoke');
  const options = { cwd:root, stdio:'inherit', timeout:120_000 };
  execFileSync('/usr/bin/say', ['-v','Samantha','-r','155','-o',audio,
    'A planet moves in an orbit around its star. The orbit of a planet can be measured over time.'], options);
  execFileSync('/usr/bin/xcrun', ['swiftc','-parse-as-library','-module-cache-path',join(dir,'modules'),
    'src-tauri/native/LectureTranscriber.swift','tests/native/lecture-smoke.swift','-o',runner], options);
  execFileSync(runner, [audio], options);
} finally {
  await rm(dir, {recursive:true, force:true});
}
