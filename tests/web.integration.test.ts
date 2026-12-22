import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';

const runProcess = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'frameproof-web-cli-'));

async function runCase(name: string) {
  const out = join(work, name);
  const spec = join(root, 'examples', 'basic', 'web-' + name + '.json');
  let code = 0;
  let logs = '';
  try { const r = await runProcess(process.execPath, [cli, spec, '--out', out, '--backend', 'web'], { cwd: root, timeout: 90000 }); logs = r.stdout; }
  catch (error) {
    const child = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof child.code !== 'number') throw error;
    code = child.code;
    logs = (child.stdout ?? '') + (child.stderr ?? '');
  }
  const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8').catch(() => {
    throw new Error('Missing report (exit ' + code + '): ' + logs);
  }));
  return { code, out, report };
}

test('explicit web backend compares genuine Remotion exports against Player on fixed fixture', async () => {
  const { code, out, report } = await runCase('matching');
  assert.equal(code, 0, JSON.stringify(report));
  assert.equal(report.backend, 'web');
  assert.deepEqual(report.frames.map((f: { frame: number }) => f.frame), [0, 12, 23]);
  assert(report.frames.every((f: { status: string; changed_ratio: number }) => f.status === 'match' && f.changed_ratio <= 0.001));
  for (const kind of ['preview', 'export', 'diff']) {
    const png = PNG.sync.read(await readFile(join(out, '12-' + kind + '.png')));
    assert.equal(png.width, 480);
    assert.equal(png.height, 270);
  }
});

test('explicit web backend detects late drift and does not label an early stable frame as regressed', async () => {
  const { code, out, report } = await runCase('drift');
  assert.equal(code, 1, JSON.stringify(report));
  assert.equal(report.backend, 'web');
  assert.deepEqual(report.frames.map((f: { status: string }) => f.status), ['match', 'mismatch', 'mismatch']);
  assert(report.frames.slice(1).every((f: { changed_ratio: number }) => f.changed_ratio > 0.12 && f.changed_ratio < 0.18));
  const pixel = async (name: string) => {
    const png = PNG.sync.read(await readFile(join(out, '12-' + name + '.png')));
    const at = (80 * png.width + 320) * 4;
    return Array.from(png.data.subarray(at, at + 4));
  };
  assert.deepEqual(await pixel('preview'), [0, 57, 52, 255]);
  const rendered = await pixel('export');
  // Color channels may differ by one level across canvas implementations; the deliberate rust-red fill is distinct.
  assert(rendered[0] > 95 && rendered[1] < 50 && rendered[2] < 50 && rendered[3] === 255);
});


test('genuine web capture exposes a three-level delta the old gate passes, and optional channel ceiling fails', async()=>{
  const normal=await runCase('subtle');
  const strict=await runCase('subtle-strict');
  assert.equal(normal.report.backend,'web');
  assert.equal(normal.code,0,JSON.stringify(normal.report));
  assert.equal(strict.code,1,JSON.stringify(strict.report));
  assert.deepEqual(normal.report.frames.map((frame:{frame:number})=>frame.frame),[2,8]);
  const stable=normal.report.frames[0],diff=normal.report.frames[1],gated=strict.report.frames[1];
  assert.equal(stable.exact_rgba.max_channel_delta,0);
  assert.equal(diff.changed_pixels,0);
  assert.equal(diff.exact_rgba.max_channel_delta,3);
  assert.equal(diff.exact_rgba.different_pixels,192);
  assert.deepEqual(diff.exact_rgba.bounds,{x:72,y:39,width:16,height:12});
  assert.deepEqual(diff.exact_rgba.peak,{x:72,y:39,channel:'R',preview:80,export:83});
  assert.deepEqual(diff.exact_rgba,gated.exact_rgba);
  assert.equal(gated.channel_limit_exceeded,true);
  assert.equal(strict.report.frames[0].channel_limit_exceeded,false);
  const zoom=PNG.sync.read(await readFile(join(normal.out,'8-exact-zoom.png')));
  assert.equal(zoom.height,108);
  assert.equal(zoom.width,328);
});

