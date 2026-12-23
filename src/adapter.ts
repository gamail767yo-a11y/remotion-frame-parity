import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, type BrowserContext } from 'playwright';
import type { Config } from './types.js';

const PREVIEW_URL = 'http://127.0.0.1:48913/';
const VIEWPORT_LIMIT = 4096;
const PIXEL_LIMIT = 16_777_216;
const SOURCE_LIMIT = 20 * 1024 * 1024;
const PROPS_LIMIT = 512 * 1024;
const requireOwn = createRequire(import.meta.url);

export class RenderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RenderError';
  }
}

export interface CaptureInfo {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  browserVersion: string;
}

export function checkedFrames(frames: readonly number[], duration: number): void {
  if (!Number.isSafeInteger(duration) || duration < 1) throw new RenderError('Composition has invalid duration.');
  if (frames.length === 0) throw new RenderError('At least one frame must be selected.');
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= duration) {
      throw new RenderError('Frame ' + String(frame) + ' is outside 0–' + (duration - 1) + '.');
    }
  }
}

export function checkedDimensions(width: number, height: number, fps: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > VIEWPORT_LIMIT || height > VIEWPORT_LIMIT ||
      width * height > PIXEL_LIMIT || !Number.isFinite(fps) || fps <= 0) {
    throw new RenderError('Unsupported composition dimensions or fps. FrameProof v0.1 caps dimensions at 4096 × 4096.');
  }
}

export function effectiveProps(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RenderError('Resolved composition props must be a JSON object.');
  }
  const seen = new WeakSet<object>();
  function validate(entry: unknown, depth: number): void {
    if (depth > 32) throw new RenderError('Resolved composition props are too deeply nested.');
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return;
    if (typeof entry === 'number' && Number.isFinite(entry)) return;
    if (typeof entry !== 'object' || entry === undefined || entry === null) {
      throw new RenderError('Resolved composition props include a value outside JSON.');
    }
    if (!Array.isArray(entry) && ![Object.prototype, null].includes(Object.getPrototypeOf(entry))) {
      throw new RenderError('Resolved composition props include an unsupported object. Use plain JSON props.');
    }
    if (seen.has(entry)) throw new RenderError('Resolved composition props include a circular reference.');
    seen.add(entry);
    Object.values(entry).forEach(child => validate(child, depth + 1));
    seen.delete(entry);
  }
  validate(value, 0);
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > PROPS_LIMIT) throw new RenderError('Resolved composition props exceed 512 KiB.');
  return JSON.parse(json) as Record<string, unknown>;
}

async function browserPath(override?: string): Promise<string> {
  const supplied = override ?? (process.env.FRAMEPROOF_CHROMIUM || undefined);
  if (supplied !== undefined && (!supplied || !isAbsolute(supplied))) {
    throw new RenderError('FRAMEPROOF_CHROMIUM must identify an absolute browser executable.');
  }
  try {
    if (supplied !== undefined) {
      const path = await realpath(supplied);
      await access(path, constants.X_OK);
      return path;
    }
    const { ensureBrowser } = await import('@remotion/renderer');
    const available = await ensureBrowser({ logLevel: 'error' });
    if (!('path' in available) || typeof available.path !== 'string') throw new Error('No browser executable.');
    return available.path;
  } catch (error) {
    throw new RenderError('Chromium was not available; install the renderer browser or set FRAMEPROOF_CHROMIUM.', { cause: error });
  }
}

async function projectRoot(path: string): Promise<string> {
  let current = dirname(path);
  for (let i = 0; i < 16; i++) {
    try { await access(join(current, 'package.json'), constants.R_OK); return current; }
    catch { /* use the closest package directory */ }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirname(path);
}

function previewSource(previewEntry: string): string {
  return [
    'import React from "react";',
    'import {createRoot} from "react-dom/client";',
    'import {Player} from "@remotion/player";',
    'import Composition from ' + JSON.stringify(previewEntry.replaceAll('\\', '/')) + ';',
    'const settings = globalThis.__frameproofSettings;',
    'const ref = React.createRef();',
    'globalThis.__frameproofReadFrame = () => ref.current?.getCurrentFrame() ?? null;',
    'function Broken({error}) {',
    '  return React.createElement("div", {"data-frameproof-error":""}, String(error));',
    '}',
    'createRoot(document.querySelector("#frameproof")).render(React.createElement(Player, {',
    '  ref, component: Composition, inputProps: settings.props,',
    '  durationInFrames: settings.durationInFrames, fps: settings.fps,',
    '  compositionWidth: settings.width, compositionHeight: settings.height,',
    '  style: {width: settings.width, height: settings.height},',
    '  initialFrame: settings.frame, autoPlay: false, controls: false,',
    '  allowFullscreen: false, clickToPlay: false, doubleClickToFullscreen: false,',
    '  spaceKeyToPlayOrPause: false, numberOfSharedAudioTags: 0,',
    '  errorFallback: Broken, renderLoading: () => React.createElement("div",{"data-frameproof-loading":""})',
    '}));',
  ].join('\n');
}

async function bundlePreview(previewEntry: string, output: string, backend: PreviewBackend = 'player'): Promise<Map<string, { type: string; body: string }>> {
  try {
    const files = new Map<string, { type: string; body: string }>();
    const result = await build({
      absWorkingDir: dirname(previewEntry),
      stdin: { contents: backend === 'player' ? previewSource(previewEntry) : webExportSource(previewEntry), loader: 'tsx', sourcefile: 'frameproof-player.tsx', resolveDir: dirname(previewEntry) },
      bundle: true,
      platform: 'browser',
      jsx: 'automatic',
      logLevel: 'silent',
      outdir: output,
      entryNames: 'frameproof-player',
      write: false,
      // Use one React/Remotion singleton across the generated Player and the composition.
      alias: {
        react: dirname(requireOwn.resolve('react/package.json')),
        'react-dom': dirname(requireOwn.resolve('react-dom/package.json')),
        remotion: dirname(requireOwn.resolve('remotion/package.json')),
      },
      nodePaths: [dirname(dirname(dirname(requireOwn.resolve('@remotion/player/package.json'))))],
      loader: {
        '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
        '.svg': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl',
      },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    if (result.outputFiles.reduce((size, file) => size + file.contents.length, 0) > SOURCE_LIMIT) {
      throw new RenderError('Preview browser bundle exceeds 20 MiB.');
    }
    const js = result.outputFiles.find(file => file.path.endsWith('.js'));
    if (!js) throw new RenderError('No browser entry was emitted for the Player.');
    const css = result.outputFiles.find(file => file.path.endsWith('.css'));
    files.set('/', { type: 'text/html; charset=utf-8', body: [
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>FrameProof Player</title>',
      '<style>html,body,#frameproof{margin:0;padding:0;overflow:hidden;background:transparent}</style>',
      ...(css ? ['<link rel="stylesheet" href="/preview.css">'] : []),
      '</head><body><div id="frameproof"></div><script defer src="/preview.js"></script></body></html>',
    ].join('') });
    files.set('/preview.js', { type: 'text/javascript; charset=utf-8', body: js.text });
    if (css) files.set('/preview.css', { type: 'text/css; charset=utf-8', body: css.text });
    return files;
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('Could not bundle ' + backend + '. Preview entry must default-export a compatible React composition.', { cause: error });
  }
}
async function guard<T>(promise: Promise<T>, timeout: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RenderError(message)), timeout);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function captureFrames(
  cfg: Config,
  out: string,
  options?: { browserExecutable?: string },
): Promise<CaptureInfo> {
  // Remotion 4.0.550 uses this when binding its local renderer server. Fail early on locked-down hosts.
  try { networkInterfaces(); } catch (error) {
    throw new RenderError('The canonical Remotion renderer cannot enumerate network interfaces on this host. No render verdict.', { cause: error });
  }
  const path = await browserPath(options?.browserExecutable);
  const work = await mkdtemp(join(tmpdir(), 'frameproof-capture-'));
  let sourceBrowser: Awaited<ReturnType<typeof import('@remotion/renderer').openBrowser>> | undefined;
  let previewBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    // Only the canonical server path needs webpack and these renderer entry points.
    const { bundle } = await import('@remotion/bundler');
    const { makeCancelSignal, openBrowser, renderStill, selectComposition } = await import('@remotion/renderer');
    const bundleDir = await bundle({
      entryPoint: cfg.entry,
      rootDir: await projectRoot(cfg.entry),
      outDir: join(work, 'remotion'),
      enableCaching: false,
    });
    try {
      sourceBrowser = await openBrowser('chrome', { browserExecutable: path, logLevel: 'error' });
    } catch (error) {
      throw new RenderError('Remotion could not launch the requested Chromium executable.', { cause: error });
    }
    const composition = await selectComposition({
      serveUrl: bundleDir, id: cfg.composition_id, inputProps: cfg.input_props,
      puppeteerInstance: sourceBrowser, browserExecutable: path, logLevel: 'error',
      timeoutInMilliseconds: cfg.timeout_ms,
    });
    const { width, height, fps, durationInFrames } = composition;
    checkedDimensions(width, height, fps);
    checkedFrames(cfg.frames, durationInFrames);
    const props = effectiveProps(composition.props);
    const assets = await bundlePreview(cfg.preview_entry, join(work, 'preview'));
    try {
      previewBrowser = await chromium.launch({ executablePath: path, headless: true, timeout: cfg.timeout_ms });
    } catch (error) {
      throw new RenderError('Playwright could not launch the same Chromium executable used by Remotion.', { cause: error });
    }
    for (const frame of cfg.frames) {
      await capturePreview(previewBrowser, assets, { frame, width, height, fps, durationInFrames, props },
        join(out, frame + '-preview.png'), cfg.timeout_ms);
      const { cancelSignal, cancel } = makeCancelSignal();
      const timer = setTimeout(cancel, cfg.timeout_ms + 4000);
      try {
        await renderStill({
          serveUrl: bundleDir, composition, frame, output: join(out, frame + '-export.png'),
          inputProps: cfg.input_props, imageFormat: 'png', overwrite: false, scale: 1,
          puppeteerInstance: sourceBrowser, browserExecutable: path, logLevel: 'error',
          timeoutInMilliseconds: cfg.timeout_ms, cancelSignal,
        });
      } catch (error) {
        throw new RenderError('Canonical Remotion export failed at frame ' + frame + '.', { cause: error });
      } finally { clearTimeout(timer); }
    }
    return { width, height, fps, durationInFrames, browserVersion: previewBrowser.version() };
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('Cannot bundle or select composition "' + cfg.composition_id + '".', { cause: error });
  } finally {
    if (previewBrowser) await guard(previewBrowser.close(), 4000, 'Browser cleanup timed out.').catch(() => {});
    if (sourceBrowser) await guard(sourceBrowser.close({ silent: true }), 4000, 'Renderer cleanup timed out.').catch(() => {});
    await rm(work, { force: true, recursive: true }).catch(() => {});
  }
}

interface PreviewSettings {
  frame: number; width: number; height: number; fps: number;
  durationInFrames: number; props: Record<string, unknown>;
}
type PlayerWindow = Window & {
  __frameproofSettings: PreviewSettings;
  __frameproofReadFrame?: () => number | null;
};

async function routeAssets(context: BrowserContext, assets: ReadonlyMap<string, { type: string; body: string }>): Promise<void> {
    // No listening HTTP server: route only the generated preview document and its in-memory assets.
    await context.route(/.*/, async route => {
      const url = new URL(route.request().url());
      const target = url.origin === new URL(PREVIEW_URL).origin && assets.get(url.pathname);
      if (!target) { await route.abort('blockedbyclient'); return; }
      await route.fulfill({ contentType: target.type, body: target.body, status: 200 });
    });
    await context.routeWebSocket(/.*/, route => route.close({ code: 1008, reason: 'Preview does not use WebSockets.' }));
}

async function capturePreview(
  browser: NonNullable<Awaited<ReturnType<typeof chromium.launch>>>,
  assets: ReadonlyMap<string, { type: string; body: string }>,
  settings: PreviewSettings,
  output: string,
  timeout: number,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: settings.width, height: settings.height },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  try {
    await routeAssets(context, assets);
    await context.addInitScript(data => { (window as unknown as PlayerWindow).__frameproofSettings = data; }, settings);
    const page = await context.newPage();
    let pageError: Error | undefined;
    page.on('pageerror', error => { pageError = error; });
    await page.goto(PREVIEW_URL, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForFunction(frame => Boolean(document.querySelector('[data-frameproof-error]')) ||
      ((window as unknown as PlayerWindow).__frameproofReadFrame?.() === frame &&
        !document.querySelector('[data-frameproof-loading]') &&
        Boolean(document.querySelector('#frameproof > *'))),
    settings.frame, { timeout });
    if (pageError || await page.locator('[data-frameproof-error]').count() > 0) {
      throw new RenderError('React Player reported an error at frame ' + settings.frame + '.', { cause: pageError });
    }
    await guard(page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images).map(img => img.decode()));
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }), timeout, 'Preview fonts, images or animation frames did not settle.');
    if (pageError || await page.locator('[data-frameproof-error], [data-frameproof-loading]').count() > 0) {
      throw new RenderError('React Player did not finish successfully at frame ' + settings.frame + '.', { cause: pageError });
    }
    const frame = await page.evaluate(() => (window as unknown as PlayerWindow).__frameproofReadFrame?.());
    if (frame !== settings.frame) throw new RenderError('React Player left the requested frame before capture.');
    await page.screenshot({ path: output, type: 'png', omitBackground: true, scale: 'css', timeout });
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('Cannot capture Player preview at frame ' + settings.frame + '.', { cause: error });
  } finally { await guard(context.close(), 3000, 'Preview cleanup timed out.').catch(() => {}); }
}


export type KnownMetadata = Pick<CaptureInfo, 'width' | 'height' | 'fps' | 'durationInFrames'>;

/** Exercise the real Player independently; does not certify Node renderer parity. */
export async function captureKnownPreview(
  cfg: Config,
  out: string,
  meta: KnownMetadata,
  options?: { browserExecutable?: string },
): Promise<CaptureInfo> {
  const { width, height, fps, durationInFrames } = meta;
  checkedDimensions(width, height, fps);
  checkedFrames(cfg.frames, durationInFrames);
  const props = effectiveProps(cfg.input_props);
  const source = await browserPath(options?.browserExecutable);
  const folder = await mkdtemp(join(tmpdir(), 'frameproof-preview-check-'));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const assets = await bundlePreview(cfg.preview_entry, folder);
    browser = await chromium.launch({ executablePath: source, headless: true, timeout: cfg.timeout_ms });
    for (const frame of cfg.frames) {
      await capturePreview(browser, assets, { frame, width, height, fps, durationInFrames, props },
        join(out, frame + '-preview.png'), cfg.timeout_ms);
    }
    return { ...meta, browserVersion: browser.version() };
  } finally {
    if (browser) await guard(browser.close(), 4000, 'Browser cleanup timed out.').catch(() => {});
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}


type PreviewBackend = 'player' | 'web-export';

function webExportSource(entry: string): string {
  return [
    'import {renderStillOnWeb} from "@remotion/web-renderer";',
    'import Composition from ' + JSON.stringify(entry.replaceAll('\\', '/')) + ';',
    'globalThis.__frameproofWebExport = async (settings, timeout) => {',
    '  const safety = new AbortController();',
    '  const timer = setTimeout(() => safety.abort(), timeout);',
    '  try {',
    '    const still = await renderStillOnWeb({',
    '      composition: {id: settings.id, component: Composition, width: settings.width,',
    '        height: settings.height, fps: settings.fps, durationInFrames: settings.durationInFrames},',
    '      frame: settings.frame, inputProps: settings.props, signal: safety.signal,',
    '      delayRenderTimeoutInMilliseconds: timeout, logLevel: "error"});',
    '    const png = await still.blob({format:"png"});',
    '    return await new Promise((resolve,reject) => {',
    '      const reader = new FileReader();',
    '      reader.onerror = () => reject(new Error("PNG could not be read"));',
    '      reader.onload = () => resolve(String(reader.result).split(",")[1]);',
    '      reader.readAsDataURL(png);',
    '    });',
    '  } finally { clearTimeout(timer); }',
    '};',
  ].join('\n');
}

type WebWindow = Window & {
  __frameproofWebExport?: (settings: PreviewSettings & { id: string }, timeout: number) => Promise<string>;
};

async function captureWebExport(
  browser: NonNullable<Awaited<ReturnType<typeof chromium.launch>>>,
  assets: ReadonlyMap<string, { type: string; body: string }>,
  settings: PreviewSettings & { id: string },
  path: string,
  timeout: number,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: settings.width, height: settings.height },
    deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false,
  });
  try {
    await routeAssets(context, assets);
    const page = await context.newPage();
    await page.goto(PREVIEW_URL, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForFunction(() =>
      typeof (window as unknown as WebWindow).__frameproofWebExport === 'function',
      undefined, { timeout });
    const encoded = await guard(page.evaluate(async ({ settings, timeout }) =>
      (window as unknown as WebWindow).__frameproofWebExport!(settings, timeout),
    { settings, timeout }), timeout + 3000, 'In-browser Remotion PNG export timed out.');
    const png = Buffer.from(encoded, 'base64');
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      throw new RenderError('In-browser Remotion export did not produce a PNG.');
    }
    await writeFile(path, png, { flag: 'wx' });
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError('In-browser Remotion export failed at frame ' + settings.frame + '.', { cause: error });
  } finally { await guard(context.close(), 3000, 'Web renderer cleanup timed out.').catch(() => {}); }
}

/** Distinct opt-in in-browser Remotion export, not evidence of Node renderer parity. */
export async function captureWebFrames(
  cfg: Config,
  out: string,
  meta: KnownMetadata,
  options?: { browserExecutable?: string },
): Promise<CaptureInfo> {
  const { width, height, fps, durationInFrames } = meta;
  checkedDimensions(width, height, fps);
  checkedFrames(cfg.frames, durationInFrames);
  const props = effectiveProps(cfg.input_props);
  const source = await browserPath(options?.browserExecutable);
  const folder = await mkdtemp(join(tmpdir(), 'frameproof-web-render-'));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const preview = await bundlePreview(cfg.preview_entry, join(folder, 'preview'));
    const renderer = await bundlePreview(cfg.preview_entry, join(folder, 'web-export'), 'web-export');
    browser = await chromium.launch({ executablePath: source, headless: true, timeout: cfg.timeout_ms });
    for (const frame of cfg.frames) {
      const settings = { frame, width, height, fps, durationInFrames, props, id: cfg.composition_id };
      await capturePreview(browser, preview, settings, join(out, frame + '-preview.png'), cfg.timeout_ms);
      await captureWebExport(browser, renderer, settings, join(out, frame + '-export.png'), cfg.timeout_ms);
    }
    return { ...meta, browserVersion: browser.version() };
  } finally {
    if (browser) await guard(browser.close(), 4000, 'Browser cleanup timed out.').catch(() => {});
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

