import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PNG } from 'pngjs';

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
const fixture=fileURLToPath(new URL('../../examples/dynamic-metadata/',import.meta.url));
const background=[16,24,32,255];
const early=[69,81,92,255], final=[241,243,160,255];

test('canonical CLI uses calculated dimensions, effective props and final valid frame', {timeout:240_000}, async()=>{
  const dir=await mkdtemp(join(tmpdir(),'frameproof-dynamic-'));
  try {
    for(const [name,expectedExit,expectedStatuses,palette] of [
      ['matching',0,['match','match'],[50,199,181,255]],
      ['drift',1,['match','mismatch'],[255,183,64,255]],
    ] as const){
      const out=join(dir,name);
      const result=spawnSync(process.execPath,[cli,join(fixture,name+'.json'),'--backend','server','--out',out],
        {encoding:'utf8',timeout:70_000});
      assert.equal(result.status,expectedExit,result.stderr+' '+result.stdout);
      const report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
      assert.equal(report.exit_code,expectedExit);
      assert.equal(report.backend,'server');
      assert.equal(report.composition_id,'DynamicCard');
      const {width,height,fps,durationInFrames}=report.metadata;
      assert.deepEqual({width,height,fps,durationInFrames},{width:64,height:40,fps:24,durationInFrames:7});
      assert.deepEqual(report.frames.map((f:{frame:number})=>f.frame),[0,6]);
      assert.deepEqual(report.frames.map((f:{status:string})=>f.status),expectedStatuses);
      for(const frame of [0,6]){
        for(const lane of ['preview','export','diff']){
          const png=PNG.sync.read(await readFile(join(out,frame+'-'+lane+'.png')));
          assert.equal(png.width,64);
          assert.equal(png.height,40);
          if(lane==='diff') continue;
          const pixel=(x:number,y:number)=>[...png.data.subarray((y*png.width+x)*4,(y*png.width+x)*4+4)];
          assert.deepEqual(pixel(54,26),palette,'effective palette (including registered default)');
          assert.deepEqual(pixel(49,26),name==='drift'&&frame===6&&lane==='export'?background:palette);
          assert.deepEqual(pixel(3,3),frame===6?final:early,'real selected frame and resolved duration');
        }
      }
    }
    const out=join(dir,'invalid');
    const result=spawnSync(process.execPath,[cli,join(fixture,'invalid.json'),'--backend','server','--out',out],
      {encoding:'utf8',timeout:70_000});
    assert.equal(result.status,2,result.stderr+' '+result.stdout);
    const report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
    assert.equal(report.exit_code,2);
    assert.equal(report.backend,'server');
    assert.deepEqual(report.frames,[]);
    assert.match(report.error,/Frame 7 is outside 0–6/);
    assert.equal((await readdir(out)).some(p=>p.endsWith('.png')),false);
  } finally {await rm(dir,{recursive:true,force:true});}
});
