import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { compareFrame, writeReport, type FrameResult, type Report, type Tolerance } from "../src/report.js";

const exact: Tolerance = { threshold: 0, max_changed_ratio: 0 };
const black = [0, 0, 0, 255];
const white = [255, 255, 255, 255];
const same: FrameResult = { frame: 0, status: "match", changed_pixels: 0, changed_ratio: 0, width: 2, height: 2 };
const report = (frames: FrameResult[] = [same]): Report => ({
  schema_version: 1, composition_id: "demo", tolerance: exact, frames, exit_code: 0,
});
function png(width = 2, height = 2, fill = black, changed: Record<number, number[]> = {}): Buffer {
  const img = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) img.data.set(changed[i] ?? fill, i * 4);
  return PNG.sync.write(img);
}
async function framePair(dir: string, frame: number, preview: Buffer = png(), exported: Buffer = png()): Promise<void> {
  await writeFile(join(dir, String(frame) + "-preview.png"), preview);
  await writeFile(join(dir, String(frame) + "-export.png"), exported);
}
async function inDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "frameproof-report-"));
  try { await body(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test("identical frames match and produce a valid visual artifact", () => inDir(async dir => {
  await framePair(dir, 0);
  const {exact_rgba,...baseline}=await compareFrame(0,dir,exact);
  assert.deepEqual(baseline,same);
  assert.equal(exact_rgba?.different_pixels,0);
  const diff = PNG.sync.read(await readFile(join(dir, "0-diff.png")));
  assert.equal(diff.width, 2);
  assert.equal(diff.height, 2);
}));

test("a single changed pixel yields exactly one fourth changed area", () => inDir(async dir => {
  await framePair(dir, 8, png(), png(2, 2, black, { 2: white }));
  const {exact_rgba,...baseline}=await compareFrame(8,dir,exact);
  assert.equal(exact_rgba?.different_pixels,1);
  assert.deepEqual(baseline, {
    ...same, frame: 8, status: "mismatch", changed_pixels: 1, changed_ratio: 0.25,
  });
}));

test("changed area exactly on the maximum tolerance still passes", () => inDir(async dir => {
  await framePair(dir, 1, png(), png(2, 2, black, { 1: white }));
  const compared = await compareFrame(1, dir, { threshold: 0, max_changed_ratio: 0.25 });
  assert.equal(compared.status, "match");
  assert.equal(compared.changed_pixels, 1);
}));

test("changed area just above the allowance fails without percentage rounding", () => inDir(async dir => {
  await framePair(dir, 2, png(), png(2, 2, black, { 1: white }));
  const compared = await compareFrame(2, dir, { threshold: 0, max_changed_ratio: 0.249999 });
  assert.equal(compared.status, "mismatch");
}));

test("maximum allowed area accepts every changed pixel but still records the changes", () => inDir(async dir => {
  await framePair(dir, 3, png(), png(2, 2, white));
  const compared = await compareFrame(3, dir, { threshold: 0, max_changed_ratio: 1 });
  assert.equal(compared.status, "match");
  assert.equal(compared.changed_pixels, 4);
  assert.equal(compared.changed_ratio, 1);
}));

test("color threshold suppresses a tiny color delta independently of area threshold", () => inDir(async dir => {
  const a = png(2, 2, [125, 125, 125, 255]);
  const b = png(2, 2, [126, 125, 125, 255]);
  await framePair(dir, 0, a, b);
  await framePair(dir, 1, a, b);
  assert.equal((await compareFrame(0, dir, exact)).changed_pixels, 4);
  assert.equal((await compareFrame(1, dir, { threshold: 0.1, max_changed_ratio: 0 })).changed_pixels, 0);
}));

test("fully transparent RGB differences are visually equivalent", () => inDir(async dir => {
  await framePair(dir, 0, png(2, 2, [0, 0, 0, 0]), png(2, 2, [255, 18, 1, 0]));
  assert.equal((await compareFrame(0, dir, exact)).changed_pixels, 0);
}));

test("changing the opacity of a dark pixel is a visible difference", () => inDir(async dir => {
  await framePair(dir, 0, png(), png(2, 2, black, { 1: [0, 0, 0, 128] }));
  assert.equal((await compareFrame(0, dir, exact)).changed_pixels, 1);
}));

test("diff uses the changed-pixel color at the correct spatial location", () => inDir(async dir => {
  await framePair(dir, 0, png(), png(2, 2, black, { 3: white }));
  await compareFrame(0, dir, exact);
  const diff = PNG.sync.read(await readFile(join(dir, "0-diff.png")));
  assert.deepEqual([...diff.data.subarray(12, 16)], [226, 32, 73, 255]);
  assert.notDeepEqual([...diff.data.subarray(0, 4)], [226, 32, 73, 255]);
}));

test("frames with equal pixel counts and different aspect ratios do not get rescaled", () => inDir(async dir => {
  await framePair(dir, 0, png(1, 4), png(2, 2));
  await assert.rejects(compareFrame(0, dir, exact), /preview 1x4, export 2x2/u);
  await assert.rejects(lstat(join(dir, "0-diff.png")), { code: "ENOENT" });
}));

test("a bad signature is rejected before attempting decode", () => inDir(async dir => {
  const invalid = Buffer.from(png());
  invalid[0] ^= 1;
  await framePair(dir, 0, invalid, png());
  await assert.rejects(compareFrame(0, dir, exact), /invalid PNG header/u);
}));

test("a real PNG header with corrupt image data is a frame error", () => inDir(async dir => {
  const invalid = Buffer.from(png());
  invalid[invalid.length - 1] ^= 1;
  await framePair(dir, 0, png(), invalid);
  await assert.rejects(compareFrame(0, dir, exact), /invalid or corrupt PNG data/u);
}));

test("fabricated oversized dimensions are rejected before allocating the decoder output", () => inDir(async dir => {
  const invalid = Buffer.from(png());
  invalid.writeUInt32BE(0xffffffff, 16);
  await framePair(dir, 0, invalid, png());
  await assert.rejects(compareFrame(0, dir, exact), /outside the comparison limit/u);
}));

test("zero dimensions do not become valid empty comparisons", () => inDir(async dir => {
  const invalid = Buffer.from(png());
  invalid.writeUInt32BE(0, 20);
  await framePair(dir, 0, png(), invalid);
  await assert.rejects(compareFrame(0, dir, exact), /outside the comparison limit/u);
}));

test("a padded file over the byte cap does not get read into the decoder", () => inDir(async dir => {
  await framePair(dir, 0);
  await truncate(join(dir, "0-export.png"), 80 * 1024 * 1024 + 1);
  await assert.rejects(compareFrame(0, dir, exact), /within 80 MiB/u);
}));

test("a missing exact frame does not fall back to a nearby time sample", () => inDir(async dir => {
  await framePair(dir, 0);
  await framePair(dir, 2);
  await assert.rejects(compareFrame(1, dir, exact), /1-preview\.png/u);
}));

test("a preview symlink cannot read an unrelated local file", () => inDir(async dir => {
  await framePair(dir, 0);
  await symlink("0-preview.png", join(dir, "1-preview.png"), "file");
  await writeFile(join(dir, "1-export.png"), png());
  await assert.rejects(compareFrame(1, dir, exact), /regular PNG/u);
}));

test("invalid color thresholds are rejected before reading any images", () => inDir(async dir => {
  for (const threshold of [-0.1, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(compareFrame(0, dir, { threshold, max_changed_ratio: 0 }), /threshold must/u);
  }
}));

test("invalid changed-area tolerances cannot silently accept a mismatch", () => inDir(async dir => {
  for (const max_changed_ratio of [-1, 2, Number.NaN]) {
    await assert.rejects(compareFrame(0, dir, { threshold: 0, max_changed_ratio }), /max_changed_ratio must/u);
  }
}));

test("negative, fractional, and unsafe frame numbers are rejected", () => inDir(async dir => {
  for (const frame of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(compareFrame(frame, dir, exact), /nonnegative safe integer/u);
  }
}));

test("an existing diff is not overwritten", () => inDir(async dir => {
  await framePair(dir, 0);
  const path = join(dir, "0-diff.png");
  await writeFile(path, "existing");
  await assert.rejects(compareFrame(0, dir, exact), { code: "EEXIST" });
  assert.equal(await readFile(path, "utf8"), "existing");
}));

test("comparison does not rewrite either input artifact", () => inDir(async dir => {
  const preview = png();
  const exported = png(2, 2, black, { 1: white });
  await framePair(dir, 0, preview, exported);
  await compareFrame(0, dir, exact);
  assert.deepEqual(await readFile(join(dir, "0-preview.png")), preview);
  assert.deepEqual(await readFile(join(dir, "0-export.png")), exported);
}));

test("identical reruns yield identical diff PNG bytes independent of frame name", () => inDir(async dir => {
  const preview = png(3, 3, [35, 45, 100, 255]);
  const updated = png(3, 3, [35, 45, 100, 255], { 8: [245, 121, 82, 255] });
  await framePair(dir, 7, preview, updated);
  await framePair(dir, 15, preview, updated);
  await compareFrame(7, dir, exact);
  await compareFrame(15, dir, exact);
  assert.deepEqual(await readFile(join(dir, "7-diff.png")), await readFile(join(dir, "15-diff.png")));
}));

test("reports preserve exact frame indices in deterministic numerical order", () => inDir(async dir => {
  await writeReport(dir, report([{ ...same, frame: 12 }, { ...same, frame: 2 }, { ...same, frame: 101 }]));
  const raw = await readFile(join(dir, "report.json"), "utf8");
  const decoded = JSON.parse(raw) as Report;
  assert.deepEqual(decoded.frames.map(result => result.frame), [2, 12, 101]);
  assert.equal(decoded.schema_version, 1);
  assert.ok(raw.endsWith("\n"));
}));

test("HTML renders escaped composition names and errors without executable tags", () => inDir(async dir => {
  const input = { ...report([]), composition_id: 'Résumé <b id="x">', exit_code: 2 as const,
    error: '<script type="module">doStuff()</script>' };
  await writeReport(dir, input);
  const page = await readFile(join(dir, "report.html"), "utf8");
  assert.ok(page.includes("Résumé &lt;b id=&quot;x&quot;&gt;"));
  assert.ok(page.includes("&lt;script type=&quot;module&quot;&gt;"));
  assert.ok(!page.includes("<script"));
  assert.ok(page.includes("Unable to complete comparison"));
}));

test("HTML renders available artifacts using relative frame paths and skips absent ones", () => inDir(async dir => {
  await framePair(dir, 0);
  await writeReport(dir, report());
  const page = await readFile(join(dir, "report.html"), "utf8");
  assert.ok(page.includes('src="./0-preview.png"'));
  assert.ok(page.includes('src="./0-export.png"'));
  assert.ok(!page.includes("0-diff.png"));
  assert.ok(!page.includes(dir));
}));

test("HTML does not link directories or symlinks named like report artifacts", () => inDir(async dir => {
  await mkdir(join(dir, "0-export.png"));
  await symlink("0-export.png", join(dir, "0-preview.png"), "dir");
  await writeReport(dir, report());
  const page = await readFile(join(dir, "report.html"), "utf8");
  assert.ok(!page.includes('src="./0-export.png"'));
  assert.ok(!page.includes('src="./0-preview.png"'));
}));

test("HTML shows mismatch status, per-frame observed ratio, and configured threshold separately", () => inDir(async dir => {
  const mismatch: FrameResult = { ...same, status: "mismatch", changed_pixels: 1, changed_ratio: 0.25 };
  await writeReport(dir, { ...report([mismatch]), exit_code: 1, tolerance: { threshold: 0.15, max_changed_ratio: 0.1 } });
  const page = await readFile(join(dir, "report.html"), "utf8");
  assert.ok(page.includes("Result: Mismatch"));
  assert.ok(page.includes("1 changed px · 25.0000% changed"));
  assert.ok(page.includes("Pixel threshold: 0.15 · Allowed changed area: 10%"));
}));

test("root-level report files do not silently overwrite an existing result", () => inDir(async dir => {
  await writeFile(join(dir, "report.json"), "retained");
  await assert.rejects(writeReport(dir, report()), { code: "EEXIST" });
  assert.equal(await readFile(join(dir, "report.json"), "utf8"), "retained");
  await assert.rejects(lstat(join(dir, "report.html")), { code: "ENOENT" });
}));

test("report generation keeps caller frame order untouched and emits stable artifacts", () => inDir(async first =>
  inDir(async second => {
    const r = report([{ ...same, frame: 10 }, { ...same, frame: 2 }]);
    await writeReport(first, r);
    await writeReport(second, r);
    assert.deepEqual(r.frames.map(f => f.frame), [10, 2]);
    for (const name of ["report.html", "report.json"]) {
      assert.deepEqual(await readFile(join(first, name)), await readFile(join(second, name)));
    }
  }),
));

test("shows measured render settings and caps them to passive text in HTML", () => inDir(async dir => {
  const metadata = { width: 2, height: 2, fps: 29.97, durationInFrames: 80, browserVersion: "<Chromium>" };
  await writeReport(dir, { ...report(), metadata });
  const raw = await readFile(join(dir, "report.json"), "utf8");
  assert.deepEqual((JSON.parse(raw) as Report).metadata, metadata);
  const page = await readFile(join(dir, "report.html"), "utf8");
  assert.ok(page.includes("2 × 2 · 29.97 fps · 80 frames · &lt;Chromium&gt;"));
}));

