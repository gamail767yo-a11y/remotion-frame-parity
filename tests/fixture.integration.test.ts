import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PNG } from 'pngjs';

type FrameReport = {
  frame: number;
  status: 'match' | 'mismatch';
  changed_pixels: number;
  changed_ratio: number;
  width: number;
  height: number;
  exact_rgba: {
    different_pixels: number;
    max_channel_delta: number;
    peak: { x: number; y: number; channel: 'R' | 'G' | 'B' | 'A'; preview: number; export: number } | null;
  };
};
type ManifestReport = {
  schema_version: 1;
  composition_id: string;
  frames: FrameReport[];
  exit_code: number;
};

const root = await mkdtemp(join(tmpdir(), 'frameproof-fixture-e2e-'));
const demo = fileURLToPath(new URL('../examples/demo.js', import.meta.url));

async function run(fixed: boolean, expectedExit: number): Promise<ManifestReport> {
  const out = join(root, fixed ? 'match' : 'drift');
  const child = spawn(process.execPath, [demo, ...(fixed ? ['--fixed'] : []), '--out', out], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (data: string) => { log += data; });
  }
  const [code] = await once(child, 'close') as [number | null, NodeJS.Signals | null];
  assert.equal(code, expectedExit, log);
  const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8')) as ManifestReport;
  assert.equal(report.schema_version, 1);
  assert.equal(report.exit_code, expectedExit);
  assert.match(await readFile(join(out, 'report.html'), 'utf8'), /<html[\s>]/i);
  assert.deepEqual(report.frames.map(({ frame }) => frame), [0, 12, 23]);

  const pngs = (await readdir(out, { recursive: true })).filter(name => name.endsWith('.png')).sort();
  const samples = [0, 12, 23];
  const zoomFrames = fixed ? [] : [12, 23];
  const expectedPngs = [
    ...samples.flatMap(frame => ['preview', 'export', 'diff'].map(lane => `${frame}-${lane}.png`)),
    ...zoomFrames.map(frame => `${frame}-exact-zoom.png`),
  ].sort();
  assert.deepEqual(pngs, expectedPngs, 'all primary artifacts plus exact-delta zooms only for differing frames');

  for (const frame of report.frames) {
    const peak = frame.exact_rgba.peak;
    if (zoomFrames.includes(frame.frame)) {
      assert(peak, 'a differing frame must identify an exact-delta peak');
      assert(frame.exact_rgba.different_pixels > 0);
      assert(frame.exact_rgba.max_channel_delta > 0);
      const zoom = PNG.sync.read(await readFile(join(out, `${frame.frame}-exact-zoom.png`)));
      // A 4-pixel neighborhood, clipped at frame edges, is enlarged 12×.
      // There are three adjacent panels separated by two 2-pixel dividers.
      assert(peak.x >= 0 && peak.x < 480 && peak.y >= 0 && peak.y < 270);
      const cropWidth = Math.min(479, peak.x + 4) - Math.max(0, peak.x - 4) + 1;
      const cropHeight = Math.min(269, peak.y + 4) - Math.max(0, peak.y - 4) + 1;
      assert.equal(zoom.width, cropWidth * 36 + 4);
      assert.equal(zoom.height, cropHeight * 12);
    } else {
      assert.equal(peak, null);
      assert.equal(frame.exact_rgba.different_pixels, 0);
      assert.equal(frame.exact_rgba.max_channel_delta, 0);
    }
    for (const lane of ['preview', 'export', 'diff']) {
      const png = `${frame.frame}-${lane}.png`;
      const decoded = PNG.sync.read(await readFile(join(out, png)));
      assert.equal(decoded.width, 480, png);
      assert.equal(decoded.height, 270, png);
    }
  }
  return report;
}

test('fixed demo runs preview and still renderer through the CLI and all sampled frames match', { timeout: 180_000 }, async t => {
  const report = await run(true, 0);
  assert.equal(report.composition_id, 'MatchingCard');
  for (const frame of report.frames) {
    assert.equal(frame.status, 'match');
    assert.equal(frame.changed_pixels, 0);
    assert.equal(frame.changed_ratio, 0);
  }
  t.diagnostic('Matching artifacts: ' + join(root, 'match'));
});

test('drift demo compares the same frames then detects only the intended tail drift', { timeout: 180_000 }, async t => {
  const report = await run(false, 1);
  assert.equal(report.composition_id, 'DriftCard');
  assert.deepEqual(report.frames.map(frame => frame.status), ['match', 'mismatch', 'mismatch']);
  assert.equal(report.frames[0]!.changed_pixels, 0);
  for (const frame of report.frames.slice(1)) {
    // The intentionally changed 132×152 panel occupies roughly 15% of the canvas,
    // but shared glyphs and anti-aliased edges reduce the changed area.
    assert(frame.changed_ratio > 0.10 && frame.changed_ratio < 0.18, String(frame.changed_ratio));
    assert.equal(frame.changed_ratio, frame.changed_pixels / (frame.width * frame.height));
  }
  t.diagnostic('Deliberate export drift artifacts: ' + join(root, 'drift'));
});
