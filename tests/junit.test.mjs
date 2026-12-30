import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {toJUnit} from '../scripts/report-junit.mjs';

const script=fileURLToPath(new URL('../scripts/report-junit.mjs',import.meta.url));
const fixture=name=>fileURLToPath(new URL('../proof/'+name+'/report.json',import.meta.url));
const report=async name=>JSON.parse(await readFile(fixture(name),'utf8'));
const run=(input,out)=>spawnSync(process.execPath,[script,input,'--out',out],{encoding:'utf8',timeout:5000});
async function temporary(fn){
  const dir=await mkdtemp(join(tmpdir(),'frameproof-junit-'));
  try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}
}

test('recorded exact-channel diagnostic alone passes; strict cap fails the same frame',()=>temporary(async dir=>{
  const info=join(dir,'info.xml'), strict=join(dir,'strict.xml');
  assert.equal(run(fixture('subtle-info'),info).status,0);
  assert.equal(run(fixture('subtle-strict'),strict).status,1);
  const a=await readFile(info,'utf8'),b=await readFile(strict,'utf8');
  assert.match(a,/tests="2" failures="0" errors="0"/);
  assert.match(b,/tests="2" failures="1" errors="0"/);
  assert.match(b,/name="frame 8"><failure message="Exact channel limit exceeded"/);
  assert.match(b,/status=mismatch; changed_ratio=0; changed_pixels=0; max_channel_delta=3; channel_limit_exceeded=true/);
  assert.doesNotMatch(a,/<failure\b/);
}));

test('missing render verdict is an error even when no frame is available',()=>temporary(async dir=>{
  const out=join(dir,'no-verdict.xml');
  const result=run(fixture('server-no-verdict'),out);
  assert.equal(result.status,2);
  const xml=await readFile(out,'utf8');
  assert.match(xml,/tests="1" failures="0" errors="1"/);
  assert.match(xml,/<error message="No render verdict"/);
  assert.doesNotMatch(xml,/network interfaces/);
}));

test('partial no-verdict report retains sampled mismatch and adds an error',async()=>{
  const r=await report('subtle-strict');
  r.exit_code=2;
  r.error='PRIVATE_ERROR <&"';
  r.composition_id='PRIVATE_COMPOSITION <&"';
  r.input_props={secret:'PRIVATE_PROPS'};
  r.frames[1].image_path='/tmp/PRIVATE_PATH';
  const xml=toJUnit(r);
  assert.match(xml,/tests="3" failures="1" errors="1"/);
  assert.doesNotMatch(xml,/PRIVATE_|<\&/);
});

test('changed-area mismatch is represented independent of exact-channel gate',async()=>{
  const r=await report('subtle-info');
  r.frames[1].status='mismatch';
  r.frames[1].changed_pixels=192;
  r.frames[1].changed_ratio=192/(160*90);
  r.exit_code=1;
  assert.match(toJUnit(r),/name="frame 8"><failure message="Changed area exceeded"/);
});

test('malformed and contradictory data cannot create a passing suite',()=>temporary(async dir=>{
  const valid=await report('subtle-strict');
  for(const r of [
    {...valid,schema_version:2},
    {...valid,frames:[]},
    {...valid,exit_code:0},
    {...valid,frames:[valid.frames[0],valid.frames[0]]},
    {...valid,frames:[{...valid.frames[1],status:'match'}]},
    {...valid,frames:[{...valid.frames[1],changed_ratio:'<PRIVATE_INPUT'}]},
    {...valid,frames:[{...valid.frames[1],exact_rgba:null}]},
  ]){
    const input=join(dir,'input.json'),out=join(dir,'bad.xml');
    await writeFile(input,JSON.stringify(r));
    const converted=run(input,out);
    assert.equal(converted.status,2);
    assert.doesNotMatch(converted.stderr,/PRIVATE_INPUT/);
    await assert.rejects(readFile(out),{code:'ENOENT'});
  }
  await writeFile(join(dir,'input.json'),'{"broken": PRIVATE_INPUT');
  const result=run(join(dir,'input.json'),join(dir,'bad.xml'));
  assert.equal(result.status,2);
  assert.doesNotMatch(result.stderr,/PRIVATE_INPUT/);
}));

test('ratio consistency is exact even immediately beside the changed-area threshold',async()=>{
  const r=await report('subtle-info');
  r.tolerance.max_changed_ratio=0.99999999999975;
  r.frames=[{frame:1,status:'match',width:1,height:1,changed_pixels:1,changed_ratio:0.9999999999995}];
  assert.throws(()=>toJUnit(r),/Invalid frame-parity report/);
  r.frames[0].changed_ratio=1;
  r.frames[0].status='mismatch';
  r.exit_code=1;
  assert.match(toJUnit(r),/failures="1"/);
  r.frames[0].frame=1_000_000;
  assert.match(toJUnit(r),/name="frame 1000000"/);
  r.frames[0].frame=1_000_001;
  assert.throws(()=>toJUnit(r),/Invalid frame-parity report/);
});

test('bounded regular input and exclusive output prevent oversized reads or overwrites',()=>temporary(async dir=>{
  const out=join(dir,'preserved.xml'),big=join(dir,'large.json');
  await writeFile(out,'keep original');
  assert.equal(run(fixture('subtle-info'),out).status,2);
  assert.equal(await readFile(out,'utf8'),'keep original');
  await writeFile(big,' '.repeat(1024*1024+1));
  assert.equal(run(big,join(dir,'large.xml')).status,2);
  await assert.rejects(readFile(join(dir,'large.xml')),{code:'ENOENT'});
  // Windows unprivileged symlink creation may be unavailable; no policy changes.
  const link=join(dir,'link.json');
  try {await symlink(fixture('subtle-info'),link);}
  catch(e){if(process.platform==='win32'&&['EPERM','EACCES'].includes(e.code))return;throw e;}
  assert.equal(run(link,join(dir,'link.xml')).status,2);
  await assert.rejects(readFile(join(dir,'link.xml')),{code:'ENOENT'});
}));
