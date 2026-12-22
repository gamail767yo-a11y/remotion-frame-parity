// Independent audit of the bundled demo, not a performance benchmark.
// The manual path deliberately does not import Frame Parity capture or report code.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const executablePath = process.env.FRAMEPROOF_CHROMIUM;
if (!executablePath || !isAbsolute(executablePath)) {
  console.error('Set FRAMEPROOF_CHROMIUM to an absolute path to one trusted Chrome Headless Shell executable. Both sides use that same binary.');
  process.exit(2);
}
await access(executablePath);
const work = await mkdtemp(join(tmpdir(), 'frame-parity-compare-'));

async function serveThumbnail(previewEntry, composition) {
  // One app hosts the same deterministic component, through the documented Thumbnail API.
  // Frame selection is explicit via the URL; Screenshot clipping is CSS pixel aligned.
  const { width, height, durationInFrames, fps, props } = composition;
  const source = [
    "import React from 'react';",
    "import {createRoot} from 'react-dom/client';",
    "import {Thumbnail} from '@remotion/player';",
    'import Scene from ' + JSON.stringify(previewEntry) + ';',
    'const frame = Number(new URL(location.href).searchParams.get("frame"));',
    'const video = ' + JSON.stringify({ compositionWidth: width, compositionHeight: height, durationInFrames, fps, inputProps: props }) + ';',
    'createRoot(document.querySelector("#root")).render(React.createElement(Thumbnail,{component:Scene,frameToDisplay:frame,...video,style:{width:video.compositionWidth,height:video.compositionHeight}}));',
  ].join('\n');
  const compiled = await build({
    stdin: { contents: source, loader: 'jsx', resolveDir: root },
    bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  });
  const server = createServer((req, res) => {
    const path = req.url?.split('?')[0];
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    if (path === '/manual.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(compiled.outputFiles[0].contents);
    } else if (path === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'" })
        .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}</style><div id="root"></div><script src="/manual.js"></script>');
    } else { res.writeHead(404).end(); }
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert(address && typeof address !== 'string');
  return {
    url: 'http://127.0.0.1:' + address.port,
    close() { return new Promise((done, fail) => server.close(error => error ? fail(error) : done())); },
  };
}

function pixels(path) { return readFile(path).then(buffer => PNG.sync.read(buffer)); }

// Straight RGBA equality is an independent oracle for these opaque non-antialiased
// fixture changes at threshold zero. Do not generalize this to arbitrary compression,
// translucency, color spaces or tolerant screenshot diff algorithms.
function differentPixels(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] ||
        a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) changed++;
  }
  return changed;
}

const previewBrowser = await chromium.launch({ executablePath, headless: true });
let exportBrowser;
try {
  exportBrowser = await openBrowser('chrome', { browserExecutable: executablePath });
  const rows = [];
  for (const name of ['matching', 'drift']) {
    const project = join(root, 'examples', 'basic', name + '.json');
    const config = JSON.parse(await readFile(project, 'utf8'));
    const absolute = file => resolve(dirname(project), file);
    assert.equal(config.tolerance?.threshold ?? 0, 0);
    assert.equal(config.tolerance?.max_changed_ratio ?? 0, 0);
    const serveUrl = await bundle({ entryPoint: absolute(config.entry), rootDir: root,
      outDir: join(work, name + '-manual-bundle'), enableCaching: false });
    const inputProps = config.input_props ?? {};
    const composition = await selectComposition({
      serveUrl, id: config.composition_id, inputProps, puppeteerInstance: exportBrowser,
    });
    const preview = await serveThumbnail(absolute(config.preview_entry), composition);
    const captures = new Map();
    try {
      for (const frame of config.frames) {
        const context = await previewBrowser.newContext({
          viewport: { width: composition.width, height: composition.height },
          deviceScaleFactor: 1, serviceWorkers: 'block',
        });
        const previewPath = join(work, name + '-' + frame + '-manual-preview.png');
        const exportPath = join(work, name + '-' + frame + '-manual-export.png');
        try {
          await context.route('**/*', route => new URL(route.request().url()).origin === preview.url
            ? route.continue() : route.abort());
          const page = await context.newPage();
          await page.goto(preview.url + '/?frame=' + frame, { timeout: 10000 });
          await page.locator('body > #root > div').waitFor({ timeout: 10000 });
          await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          await page.screenshot({ path: previewPath, scale: 'css', omitBackground: true });
        } finally { await context.close(); }
        await renderStill({
          serveUrl, composition, frame, inputProps, puppeteerInstance: exportBrowser,
          imageFormat: 'png', scale: 1, output: exportPath,
        });
        captures.set(frame, await Promise.all([pixels(previewPath), pixels(exportPath)]));
      }
    } finally { await preview.close(); }

    const output = join(work, name + '-cli');
    const child = spawn(process.execPath, [join(root, 'dist/src/cli.js'), project, '--out', output], {
      cwd: root, stdio: 'inherit', env: process.env,
    });
    const [code, signal] = await once(child, 'close');
    assert.equal(signal, null, name + ' CLI signal');
    assert.equal(code, name === 'matching' ? 0 : 1, name + ' CLI code');
    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    assert.equal(report.exit_code, code);
    assert.equal(report.composition_id, config.composition_id);
    assert.equal(report.frames.length, captures.size);
    for (const [frame, [manualPreview, manualExport]] of captures.entries()) {
      const [cliPreview, cliExport] = await Promise.all([
        pixels(join(output, frame + '-preview.png')), pixels(join(output, frame + '-export.png')),
      ]);
      const changed = differentPixels(manualPreview, manualExport);
      assert.equal(differentPixels(manualPreview, cliPreview), 0, name + ' frame ' + frame + ' preview vs manual');
      assert.equal(differentPixels(manualExport, cliExport), 0, name + ' frame ' + frame + ' export vs manual');
      assert.equal(differentPixels(cliPreview, cliExport), changed, name + ' frame ' + frame + ' diff vs manual');
      assert.equal(changed > 0, name === 'drift' && frame >= 12, name + ' frame ' + frame + ' fixture oracle');
      const reported = report.frames.find(item => item.frame === frame);
      assert(reported, name + ' frame ' + frame + ' absent in report');
      assert.equal(reported.changed_pixels, changed);
      assert.equal(reported.width, manualPreview.width);
      assert.equal(reported.height, manualPreview.height);
      assert.equal(reported.status, changed === 0 ? 'match' : 'mismatch');
      rows.push({ fixture: name, frame, width: manualPreview.width, height: manualPreview.height, changed,
        cli_exit: code, preview_matches_manual_rgba: true, export_matches_manual_rgba: true });
    }
  }
  console.log(JSON.stringify({ browser: previewBrowser.version(), comparison: 'manual Thumbnail + renderStill',
    pairs_agree: rows.length, rows, artifacts: work }, null, 2));
} finally {
  if (exportBrowser) await exportBrowser.close({ silent: true });
  await previewBrowser.close();
}
