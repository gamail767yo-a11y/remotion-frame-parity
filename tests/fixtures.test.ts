import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, test } from 'node:test';
import {
  driftPanel,
  driftStart,
  normalPanel,
  SceneGraphic,
  sceneFor,
  video,
} from '../examples/basic/ProofCard.js';
import type { Config } from '../src/types.js';

const base = new URL('../../examples/basic/', import.meta.url);
const matching = JSON.parse(await readFile(new URL('matching.json', base), 'utf8')) as Config;
const divergent = JSON.parse(await readFile(new URL('drift.json', base), 'utf8')) as Config;

function markup(frame: number, variant: 'match' | 'drift', rendering: boolean): string {
  return renderToStaticMarkup(createElement(SceneGraphic, { scene: sceneFor(frame, variant, rendering) }));
}

describe('Example manifests sample equivalent deterministic inputs', () => {
  test('use the same schema version and one-second composition metadata', () => {
    assert.equal(matching.schema_version, 1);
    assert.equal(divergent.schema_version, 1);
    assert.equal(video.durationInFrames / video.fps, 1);
  });

  test('point to the same on-disk render and Player entry modules', async () => {
    assert.equal(matching.entry, divergent.entry);
    assert.equal(matching.preview_entry, divergent.preview_entry);
    assert.notEqual(matching.entry, matching.preview_entry);
    await Promise.all([matching.entry, matching.preview_entry].map(path => access(new URL(path, base))));
  });

  test('choose different explicit prop variants and corresponding composition IDs', () => {
    assert.equal(matching.composition_id, 'MatchingCard');
    assert.deepEqual(matching.input_props, { variant: 'match' });
    assert.equal(divergent.composition_id, 'DriftCard');
    assert.deepEqual(divergent.input_props, { variant: 'drift' });
  });

  test('sample zero-based first, divergence boundary and last frame', () => {
    assert.deepEqual(divergent.frames, matching.frames);
    assert.deepEqual(matching.frames, [0, driftStart, video.durationInFrames - 1]);
    assert(matching.frames.every((frame) => Number.isSafeInteger(frame) && frame >= 0 && frame < video.durationInFrames));
  });

  test('strict tolerances cannot hide the injected difference', () => {
    assert.deepEqual(matching.tolerance, { threshold: 0, max_changed_ratio: 0 });
    assert.deepEqual(divergent.tolerance, matching.tolerance);
  });

  test('canvas resolution is small, widescreen, and exact', () => {
    assert.equal(video.width, 480);
    assert.equal(video.height, 270);
    assert.equal(video.width * 9, video.height * 16);
  });
});

describe('Scene model controls the render difference independently of frame order', () => {
  test('normal variant is identical in preview and export for all 24 frames', () => {
    for (let frame = 0; frame < video.durationInFrames; frame++) {
      assert.deepEqual(sceneFor(frame, 'match', false), sceneFor(frame, 'match', true), 'frame ' + frame);
    }
  });

  test('unset variant behaves like matching', () => {
    for (const rendering of [false, true]) {
      assert.deepEqual(sceneFor(driftStart, undefined, rendering), sceneFor(driftStart, 'match', rendering));
    }
  });

  test('drift mode preview has the same model as the matching preview', () => {
    for (const frame of divergent.frames) {
      assert.deepEqual(sceneFor(frame, 'drift', false), sceneFor(frame, 'match', false));
    }
  });

  test('drift mode export is unchanged until the boundary', () => {
    for (let frame = 0; frame < driftStart; frame++) {
      assert.deepEqual(sceneFor(frame, 'drift', true), sceneFor(frame, 'drift', false));
    }
  });

  test('boundary frame activates the drift color only in export', () => {
    assert.equal(sceneFor(driftStart - 1, 'drift', true).panelColor, normalPanel);
    assert.equal(sceneFor(driftStart, 'drift', false).panelColor, normalPanel);
    assert.equal(sceneFor(driftStart, 'drift', true).panelColor, driftPanel);
  });

  test('badge is present before the boundary and absent only from exports thereafter', () => {
    assert.equal(sceneFor(driftStart - 1, 'drift', true).showBadge, true);
    assert.equal(sceneFor(driftStart, 'drift', true).showBadge, false);
    assert.equal(sceneFor(driftStart, 'drift', false).showBadge, true);
    assert.equal(sceneFor(driftStart, 'match', true).showBadge, true);
  });

  test('last export frame remains intentionally divergent', () => {
    const frame = video.durationInFrames - 1;
    assert.equal(sceneFor(frame, 'drift', true).panelColor, driftPanel);
    assert.equal(sceneFor(frame, 'drift', true).showBadge, false);
  });

  test('drift does not move the progress meter or timeline cursor', () => {
    for (const frame of divergent.frames.slice(1)) {
      const { cursorX, meterWidth } = sceneFor(frame, 'drift', false);
      const exported = sceneFor(frame, 'drift', true);
      assert.equal(exported.cursorX, cursorX);
      assert.equal(exported.meterWidth, meterWidth);
    }
  });

  test('distinct frames draw distinct animation states within the left card', () => {
    let previous;
    for (let frame = 0; frame < video.durationInFrames; frame++) {
      const sample = sceneFor(frame, 'match', false);
      assert(sample.cursorX >= 62 && sample.cursorX <= 259);
      assert(sample.meterWidth > 0 && sample.meterWidth <= 201);
      if (previous) {
        assert(sample.cursorX > previous.cursorX);
        assert(sample.meterWidth > previous.meterWidth);
      }
      previous = sample;
    }
  });

  test('nonsequential repeated selection produces identical state', () => {
    const frame0 = sceneFor(0, 'drift', true);
    const frame12 = sceneFor(12, 'drift', true);
    sceneFor(23, 'match', false);
    assert.deepEqual(sceneFor(12, 'drift', true), frame12);
    assert.deepEqual(sceneFor(0, 'drift', true), frame0);
  });
});

describe('Actual SVG composition output', () => {
  test('matching paths emit identical SVG at each sampled frame', () => {
    for (const frame of matching.frames) assert.equal(markup(frame, 'match', false), markup(frame, 'match', true));
  });

  test('initial SVG agrees even for the deliberately divergent variant', () => {
    assert.equal(markup(0, 'drift', false), markup(0, 'drift', true));
  });

  test('different timestamps do not accidentally get identical SVG', () => {
    const styles = matching.frames.map((frame) => markup(frame, 'match', false));
    assert.equal(new Set(styles).size, matching.frames.length);
  });

  test('export markup paints a real, differently colored right panel', () => {
    assert.match(markup(driftStart, 'drift', false), /fill="#003934" data-proof-panel=""/);
    assert.match(markup(driftStart, 'drift', true), /fill="#652c28" data-proof-panel=""/);
  });

  test('badge removal is real in emitted SVG, not just unused model state', () => {
    assert.match(markup(driftStart, 'drift', false), /data-proof-badge=""/);
    assert.doesNotMatch(markup(driftStart, 'drift', true), /data-proof-badge/);
  });

  test('visible marks use no remote assets, fonts, timing libs or canvas', () => {
    const svg = markup(23, 'drift', true);
    assert.match(svg, /<svg[^>]+viewBox="0 0 480 270"/);
    assert.match(svg, /role="img"/);
    assert.doesNotMatch(svg, /https?:|href=|<script|<image|<foreignObject|<text|<canvas|@font-face|animation:/i);
  });
});
