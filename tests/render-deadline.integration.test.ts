import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// Hold a real Remotion render handle only in the exported frame, never in Player.
// The first frame completes, then the next export must hit the configured deadline.
const component = `import React, { useState } from 'react';
import { useCurrentFrame, useDelayRender, useRemotionEnvironment } from 'remotion';
export default function TimeoutCard() {
  const frame = useCurrentFrame();
  const env = useRemotionEnvironment();
  const { delayRender } = useDelayRender();
  useState(() => env.isClientSideRendering && frame === 1
    ? delayRender('synthetic held render') : null);
  return <div style={{width:32,height:32,backgroundColor:'#1879a0'}} />;
}`;

test('web render deadline leaves partial evidence but cannot pass', {timeout: 90000}, async () => {
  const dir = await mkdtemp(join(root,'.render-deadline-test-'));
  try {
    await writeFile(join(dir,'package.json'),'{"name":"render-deadline-test","private":true}');
    await writeFile(join(dir,'TimeoutCard.tsx'),component);
    await writeFile(join(dir,'root.tsx'),`import React from 'react';
      import { Composition, registerRoot } from 'remotion';
      import TimeoutCard from './TimeoutCard';
      registerRoot(() => <Composition id="TimeoutCard" component={TimeoutCard}
        width={32} height={32} fps={24} durationInFrames={2}/>);`);
    const manifest = join(dir,'scene.json');
    await writeFile(manifest,JSON.stringify({
      schema_version:1,entry:'root.tsx',preview_entry:'TimeoutCard.tsx',
      composition_id:'TimeoutCard',frames:[0,1],timeout_ms:10000,
      web_metadata:{width:32,height:32,fps:24,duration_in_frames:2},
    }));
    const out = join(dir,'out');
    const run = spawnSync(process.execPath,[cli,manifest,'--backend','web','--out',out],
      {encoding:'utf8',timeout:60000});
    assert.equal(run.error,undefined,String(run.error));
    const report = JSON.parse(await readFile(join(out,'report.json'),'utf8'));
    assert.equal(run.status,2,JSON.stringify(report) + '\n' + run.stderr);
    assert.equal(report.exit_code,2);
    assert.equal(report.backend,'web');
    assert.deepEqual(report.frames,[]);
    assert.match(run.stderr,/No frame verdict:/);
    assert.match(report.error,/export (failed at frame 1|timed out)/);
    const pngs = (await readdir(out)).filter(name => name.endsWith('.png')).sort();
    assert.deepEqual(pngs,['0-export.png','0-preview.png','1-preview.png']);
    for (const name of pngs) {
      const img = PNG.sync.read(await readFile(join(out,name)));
      assert.deepEqual([img.width,img.height],[32,32]);
      assert.deepEqual([...img.data.subarray(0,4)],[24,121,160,255]);
    }
    const html = await readFile(join(out,'report.html'),'utf8');
    assert.match(html,/Unable to complete comparison/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
