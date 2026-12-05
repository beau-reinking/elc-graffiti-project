import { execFileSync } from 'node:child_process';
import { cp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sylt = path.join(root, 'sylt');
const output = path.join(root, 'dist-jive');
const archiveQA = process.env.CF_PAGES_BRANCH === 'thistake-audio-archives' || process.env.GT_ARCHIVE_QA === '1';

execFileSync(process.execPath, [
  'node_modules/vite/bin/vite.js', 'build', '--mode', 'standalone',
  '--outDir', output, '--emptyOutDir',
], { cwd: sylt, stdio: 'inherit', env: {
  ...process.env,
  GT_ARCHIVE_QA: archiveQA ? '1' : '0',
} });
await cp(path.join(sylt, 'release'), output, { recursive: true });
// The synthetic preview harness embeds this app; production retains its frame restriction.
if (archiveQA) {
  const headers = path.join(output, '_headers');
  await writeFile(headers, (await readFile(headers, 'utf8')).replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
}
for (const license of ['DMSANS-OFL.txt', 'MANROPE-OFL.txt']) {
  await cp(path.join(root, 'licenses', license), path.join(output, 'licenses', license));
}
const encoder = path.join(output, 'encoder');
const { mkdir } = await import('node:fs/promises');
await mkdir(encoder, { recursive: true });
const core = path.join(sylt, 'node_modules/@ffmpeg/core/dist/esm');
const wasm = await readFile(path.join(core, 'ffmpeg-core.wasm'));
const checksum = createHash('sha256').update(wasm).digest('hex');
const coreJS = await readFile(path.join(core, 'ffmpeg-core.js'));
const coreName = 'ffmpeg-core-0.12.10-' + createHash('sha256').update(coreJS).digest('hex').slice(0, 12) + '.js';
const compressedName = 'ffmpeg-core-0.12.10-' + checksum.slice(0, 12) + '.wasm.gz.bin';
await writeFile(path.join(encoder, coreName), coreJS);
await writeFile(path.join(encoder, compressedName), gzipSync(wasm, { level: 9 }));
await writeFile(path.join(encoder, 'manifest.json'), JSON.stringify({
  wrapperVersion: '0.12.15', coreVersion: '0.12.10', sha256: checksum, uncompressedBytes: wasm.length,
  coreJSPath: '/encoder/' + coreName, compressedPath: '/encoder/' + compressedName,
}));
for (const name of ['FFMPEG-WRAPPER-MIT.txt', 'FFMPEG-CORE-GPL-2.0.txt', 'ENCODER-SOURCE.md']) {
  await cp(path.join(root, 'licenses', name), path.join(output, 'licenses', name));
}
await cp(path.join(sylt, 'node_modules/fflate/LICENSE'), path.join(output, 'licenses/FFLATE-MIT.txt'));
const { version } = JSON.parse(await readFile(path.join(sylt, 'package.json'), 'utf8'));
await writeFile(path.join(output, 'release.json'), JSON.stringify({
  app: 'thistake',
  version,
  commit: process.env.CF_PAGES_COMMIT_SHA ||
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
}, null, 2));

let count = 0;
for (const entry of await readdir(output, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  count++;
  const file = path.join(entry.parentPath, entry.name);
  if ((await stat(file)).size > 25 * 1024 * 1024) {
    throw new Error(`Pages asset exceeds 25 MiB: ${entry.name}`);
  }
  if (entry.name.endsWith('.js') &&
      /\/api\/(session|clips)|127\.0\.0\.1:5178|messageHandlers\??\.gtWorkspace/.test(await readFile(file, 'utf8'))) {
    throw new Error(`Native dependency in ThisTake output: ${entry.name}`);
  }
}
if (count > 20000) throw new Error('Pages Free file-count limit exceeded.');
console.log(`Built standalone ThisTake: ${count} files in dist-jive.`);
