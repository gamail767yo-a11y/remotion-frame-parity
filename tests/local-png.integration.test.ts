import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
const fixtureCode=`import React from 'react';
import {Img, useRemotionEnvironment} from 'remotion';
import tile from './public/tile.png';
export default function Tile({drift=false}){
  const env=useRemotionEnvironment();
  const shifted=drift && (env.isRendering || env.isClientSideRendering);
  return <div style={{width:32,height:32,backgroundColor:'#fff'}}><Img alt="" src={tile}
    style={{display:'block',position:'absolute',top:8,left:shifted?12:8,width:16,height:16}}/></div>;
}`;

for (const backend of ['web','server']) test(backend+' sampled local PNG has actual pixels; shifted and missing assets cannot pass', {timeout:180000}, async()=>{
  // A temporary first-party project under this checkout can resolve the pinned Remotion packages.
  const dir=await mkdtemp(join(root,'.local-png-test-'));
  try {
    const target=join(dir,'public','tile.png');
    await mkdir(join(dir,'public'));
    const tile=new PNG({width:2,height:2});
    for(let i=0;i<tile.data.length;i+=4) tile.data.set([255,53,62,255],i);
    await writeFile(target,PNG.sync.write(tile));
    await writeFile(join(dir,'package.json'),'{"name":"local-png-test","private":true}');
    await writeFile(join(dir,'Tile.tsx'),fixtureCode);
    await writeFile(join(dir,'root.tsx'),`import React from 'react';import {Composition,registerRoot} from 'remotion';
      import Tile from './Tile';registerRoot(()=> <Composition id="Tile" component={Tile}
        width={32} height={32} fps={24} durationInFrames={12}/>);`);
    for(const [mode,code] of [['matching',0],['shifted',1],['missing',2]] as const) {
      if(mode==='missing') await rm(target);
      const manifest=join(dir,'scene.json');
      await writeFile(manifest,JSON.stringify({schema_version:1,entry:'root.tsx',preview_entry:'Tile.tsx',
        composition_id:'Tile',frames:[4],timeout_ms:20000,input_props:{drift:mode==='shifted'},
        web_metadata:{width:32,height:32,fps:24,duration_in_frames:12}}));
      const out=join(dir,'out-'+mode);
      const run=spawnSync(process.execPath,[cli,manifest,'--backend',backend,'--out',out],{encoding:'utf8',timeout:55000});
      const report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
      assert.equal(run.status,code,JSON.stringify(report)+' '+run.stderr);
      assert.equal(report.exit_code,code);
      if(code===2) {assert.equal(report.frames.length,0); assert.ok(report.error); continue;}
      assert.equal(report.frames[0].status,code===0?'match':'mismatch');
      const sample=async(lane:string,x:number)=>{
        const png=PNG.sync.read(await readFile(join(out,'4-'+lane+'.png')));
        const at=(12*png.width+x)*4;
        return [...png.data.subarray(at,at+4)];
      };
      const red=[255,53,62,255],white=[255,255,255,255];
      assert.deepEqual(await sample('preview',9),red);
      assert.deepEqual(await sample('export',9),mode==='shifted'?white:red);
      assert.deepEqual(await sample('export',13),red);
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});
