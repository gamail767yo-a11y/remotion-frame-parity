import { constants } from "node:fs";
import { lstat, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import {buildDeltaZoom,inspectExactRGBA,type ExactDelta} from "./exact.js";

import type { Tolerance } from "./types.js";
export type { Tolerance } from "./types.js";

export interface FrameResult {
  frame: number;
  status: "match" | "mismatch";
  changed_pixels: number;
  changed_ratio: number;
  width: number;
  height: number;
  exact_rgba?: ExactDelta;
  channel_limit_exceeded?: boolean;
}

export interface Report {
  schema_version: 1;
  composition_id: string;
  tolerance: Tolerance;
  frames: FrameResult[];
  exit_code: 0 | 1 | 2;
  backend?: "server" | "web";
  metadata?: { width: number; height: number; fps: number; durationInFrames: number; browserVersion: string };
  error?: string;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_BYTES = 80 * 1024 * 1024;
const MAX_FRAME_PIXELS = 16 * 1024 * 1024;

function validateFrame(frame: number): void {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new RangeError("Frame number must be a nonnegative safe integer.");
  }
}

function unitValue(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(name + " must be a finite value from 0 to 1.");
  }
}

function frameName(frame: number, lane: "preview" | "export" | "diff" | "exact-zoom"): string {
  validateFrame(frame);
  return String(frame) + "-" + lane + ".png";
}

/** Read only a regular file and reject oversized PNGs before decoding. */
async function loadFrame(path: string, frame: number, lane: "preview" | "export"): Promise<PNG> {
  const name = frameName(frame, lane);
  // O_NONBLOCK prevents waiting on an accidentally named pipe; where available,
  // O_NOFOLLOW also catches a symlink substituted after the lstat.
  let bytes: Buffer;
  try {
    if (!(await lstat(path)).isFile()) throw new Error("not regular");
    const fd = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
      const st = await fd.stat();
      if (!st.isFile() || st.size < 33 || st.size > MAX_PNG_BYTES) throw new Error("invalid size");
      bytes = Buffer.allocUnsafe(st.size);
      let read = 0;
      while (read < bytes.length) {
        const part = await fd.read(bytes, read, bytes.length - read, read);
        if (part.bytesRead === 0) throw new Error("truncated");
        read += part.bytesRead;
      }
      if ((await fd.stat()).size !== st.size) throw new Error("size changed");
    } finally {
      await fd.close();
    }
  } catch {
    throw new Error("Frame " + frame + ": cannot read " + name + " as a regular PNG within 80 MiB.");
  }

  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Frame " + frame + ": invalid PNG header in " + name + ".");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0 || width * height > MAX_FRAME_PIXELS) {
    throw new Error("Frame " + frame + ": dimensions of " + name + " are outside the comparison limit (16 Mi pixels).");
  }
  try {
    const image = PNG.sync.read(bytes, { checkCRC: true });
    if (image.width !== width || image.height !== height || image.data.length !== width * height * 4) {
      throw new Error("decoded dimensions do not match");
    }
    return image;
  } catch {
    throw new Error("Frame " + frame + ": invalid or corrupt PNG data in " + name + ".");
  }
}

/** Compare input frames at the requested index; no rescaling, shifting, or frame search. */
export async function compareFrame(frame: number, out: string, tolerance: Tolerance): Promise<FrameResult> {
  return compareFrameFiles(frame, join(out,frameName(frame,"preview")), join(out,frameName(frame,"export")), out, tolerance);
}

/** Compare supplied PNG paths without claiming a preview or export was captured. */
export async function compareFrameFiles(frame: number, previewPath: string, exportPath: string, out: string, tolerance: Tolerance): Promise<FrameResult> {
  validateFrame(frame);
  unitValue(tolerance.threshold, "threshold");
  unitValue(tolerance.max_changed_ratio, "max_changed_ratio");
  const limit = tolerance.max_channel_delta;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0 || limit > 255)) {
    throw new RangeError("max_channel_delta must be an integer from 0 through 255.");
  }
  const preview = await loadFrame(previewPath, frame, "preview");
  const exported = await loadFrame(exportPath, frame, "export");
  const { width, height } = preview;
  if (width !== exported.width || height !== exported.height) {
    throw new Error(
      "Frame " + frame + ": incompatible frame dimensions (preview " + width + "x" + height +
      ", export " + exported.width + "x" + exported.height + "). No rescaling was performed.",
    );
  }

  const exact_rgba = inspectExactRGBA(preview.data,exported.data,width,height);
  const channel_limit_exceeded = limit !== undefined && exact_rgba.max_channel_delta > limit;
  const diff = new PNG({ width, height });
  const changed_pixels = pixelmatch(preview.data, exported.data, diff.data, width, height, {
    threshold: tolerance.threshold,
    includeAA: true,
    alpha: 0.13,
    diffColor: [226, 32, 73],
  });
  const changed_ratio = changed_pixels / (width * height);
  await writeFile(join(out, frameName(frame, "diff")), PNG.sync.write(diff), { flag: "wx" });
  if (exact_rgba.peak) {
    await writeFile(join(out, frameName(frame, "exact-zoom")), buildDeltaZoom(preview,exported,exact_rgba.peak), { flag: "wx" });
  }
  return {
    frame,
    status: channel_limit_exceeded || changed_ratio > tolerance.max_changed_ratio ? "mismatch" : "match",
    changed_pixels, changed_ratio, width, height, exact_rgba,
    ...(limit === undefined ? {} : {channel_limit_exceeded}),
  };
}

function html(value: string): string {
  return value.replace(/[&<>"']/gu, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

async function imageMarkup(out: string, frame: number, lane: "preview" | "export" | "diff" | "exact-zoom"): Promise<string> {
  const file = frameName(frame, lane);
  try {
    if (!(await lstat(join(out, file))).isFile()) return "";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
  return '<figure><figcaption>' + lane + '</figcaption><img loading="lazy" src="./' +
    file + '" alt="Frame ' + frame + ' ' + lane + '"></figure>';
}

export async function writeReport(out: string, result: Report): Promise<void> {
  const frames = [...result.frames].sort((left, right) => left.frame - right.frame);
  const ordered = { ...result, frames };
  const state = result.exit_code === 0 ? "Match" : result.exit_code === 1 ? "Mismatch" : "Unable to complete comparison";
  const cards: string[] = [];
  for (const f of frames) {
    validateFrame(f.frame);
    const status = f.status === "match" ? "match" : "mismatch";
    const visuals = (
      await Promise.all(["preview", "export", "diff"].map(lane =>
        imageMarkup(out, f.frame, lane as "preview" | "export" | "diff"),
      ))
    ).join("");
    const summary = f.changed_pixels + " changed px · " + (f.changed_ratio * 100).toFixed(4) +
      "% changed · " + f.width + " × " + f.height;
    const exact = f.exact_rgba;
    let exactMarkup = '';
    if (exact) {
      const peak = exact.peak;
      const bounds = exact.bounds;
      const limit = result.tolerance.max_channel_delta;
      exactMarkup = '<p class="exact">Exact RGBA: ' + exact.different_pixels + ' different px · maximum channel delta ' + exact.max_channel_delta +
        (limit === undefined ? ' · diagnostic only' : ' · channel cap ' + limit + (f.channel_limit_exceeded ? ' exceeded' : ' met')) + '</p>';
      if (peak && bounds) {
        exactMarkup += '<details><summary>Inspect the largest exact difference</summary><p>Peak (' + peak.x + ', ' + peak.y + '), ' + html(peak.channel) +
          ' channel: ' + peak.preview + ' → ' + peak.export + '. Exact bounds: (' + bounds.x + ', ' + bounds.y + '), ' + bounds.width + ' × ' + bounds.height +
          '. Coordinates start at the top-left.</p>' + await imageMarkup(out, f.frame, 'exact-zoom') +
          '<p class="exact-note">Crop from left to right: preview, export, and amplified difference. Difference levels are multiplied by 32 for diagnosis, not for comparison.</p></details>';
      }
    }
    cards.push('<article><h2>Frame ' + f.frame + ' <span class="' + status + '">' + status +
      '</span></h2><p>' + html(summary) + '</p><div class="images">' + visuals + '</div>' + exactMarkup + '</article>');
  }
  const m = result.metadata;
  const settings = m ? '<p>Render: ' + html(m.width + ' × ' + m.height + ' · ' +
    m.fps + ' fps · ' + m.durationInFrames + ' frames · ' + m.browserVersion) + '</p>' : '';
  const engine = result.backend === "web" ? "In-browser Remotion renderer (not canonical server export)" : "Canonical Remotion server export";
  const warning = result.error ? '<p class="error">' + html(result.error) + '</p>' : '';
  const page = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\' file:; base-uri \'none\'; form-action \'none\'">\n' +
    '<title>Remotion Frame Parity</title><style>' +
    'body{margin:2rem auto;max-width:84rem;padding:0 1rem;background:#101320;color:#e8edf8;font:16px system-ui}' +
    'article{background:#1b2131;border:1px solid #343f57;border-radius:1rem;padding:1rem;margin:1rem 0}' +
    '.images{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:1rem}' +
    'figure{margin:0;min-width:0}figcaption{text-transform:capitalize;margin:.4rem 0;font-weight:650}' +
    'img{display:block;width:100%;border-radius:.5rem;background:#f3f4f8}' +
    'details{margin:1rem 0;padding:.7rem;background:#141b28;border-radius:.5rem}details img{max-width:26rem;image-rendering:pixelated}.exact,.exact-note{color:#c8cee2}summary{cursor:pointer;font-weight:680}' +
    'h2 span{font:750 .75rem system-ui;padding:.25rem .5rem;border-radius:.35rem}' +
    '.match{background:#145542}.mismatch{background:#78394d}.error{color:#ffbaba;white-space:pre-wrap}' +
    '</style></head><body><main><h1>Remotion Frame Parity</h1><p>Composition: ' + html(result.composition_id) +
    '</p><p>Backend: ' + engine + '</p><p>Result: ' + state + '</p><p>Pixel threshold: ' + html(String(result.tolerance.threshold)) +
    ' · Allowed changed area: ' + html(String(result.tolerance.max_changed_ratio * 100)) +
    '%</p>' + settings + warning + cards.join("") + '</main></body></html>\n';
  await writeFile(join(out, "report.json"), JSON.stringify(ordered, null, 2) + "\n", { flag: "wx" });
  await writeFile(join(out, "report.html"), page, { flag: "wx" });
}

