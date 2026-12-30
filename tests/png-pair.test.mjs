import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile,symlink,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {PNG} from 'pngjs';

const script=fileURLToPath(new URL('../scripts/compare-pair.mjs',import.meta.url));
const preview=fileURLToPath(new URL('../proof/subtle-strict/8-preview.png',import.meta.url));
const exported=fileURLToPath(new URL('../proof/subtle-strict/8-export.png',import.meta.url));
const run=(a,b,out,...opts)=>spawnSync(process.execPath,[script,a,b,'--out',out,...opts],{encoding:'utf8',timeout:10_000});
async function temporary(fn){
  const dir=await mkdtemp(join(tmpdir(),'frameproof-pair-test-'));
  try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}
}
const report=async out=>JSON.parse(await readFile(join(out,'pair.json'),'utf8'));

test('actual published synthetic PNGs reproduce the exact low-delta witness without a renderer',()=>temporary(async dir=>{
  const info=join(dir,'info'),strict=join(dir,'strict');
  assert.equal(run(preview,exported,info).status,0);
  assert.equal(run(preview,exported,strict,'--max-channel-delta','2').status,1);
  const a=await report(info),b=await report(strict);
  for(const r of [a,b]){
    assert.equal(r.scope,'provided_png_pair');
    assert.equal(r.capture_performed,false);
    assert.equal(r.comparison.frame,undefined);
    assert.equal(r.comparison.changed_pixels,0);
    assert.equal(r.comparison.exact_rgba.different_pixels,192);
    assert.equal(r.comparison.exact_rgba.max_channel_delta,3);
    assert.deepEqual(r.comparison.exact_rgba.bounds,{x:72,y:39,width:16,height:12});
    assert.deepEqual(r.comparison.exact_rgba.peak,{x:72,y:39,channel:'R',preview:80,export:83});
  }
  assert.equal(a.exit_code,0);
  assert.equal(b.exit_code,1);
  assert.equal(b.comparison.channel_limit_exceeded,true);
  assert.deepEqual((await readdir(strict)).sort(),['diff.png','exact-zoom.png','pair.json']);
  assert.deepEqual(PNG.sync.read(await readFile(join(strict,'diff.png'))).width,160);
  assert.deepEqual(PNG.sync.read(await readFile(join(strict,'exact-zoom.png'))).height,108);
  assert.deepEqual(await readFile(join(info,'diff.png')),await readFile(join(strict,'diff.png')));
  assert.deepEqual(await readFile(join(info,'exact-zoom.png')),await readFile(join(strict,'exact-zoom.png')));
}));

test('identical PNG with strict zero gate passes; no exact-delta crop',()=>temporary(async dir=>{
  const out=join(dir,'same');
  assert.equal(run(preview,preview,out,'--max-channel-delta','0').status,0);
  const r=await report(out);
  assert.equal(r.comparison.exact_rgba.different_pixels,0);
  assert.deepEqual((await readdir(out)).sort(),['diff.png','pair.json']);
}));

test('different dimensions, corrupt/missing/oversized input and invalid flags stop without a verdict',()=>temporary(async dir=>{
  const small=join(dir,'small.png'),corrupt=join(dir,'PRIVATE_INVALID.png'),large=join(dir,'large.png');
  const pixel=new PNG({width:1,height:1});pixel.data.set([1,2,3,255]);
  await writeFile(small,PNG.sync.write(pixel));
  await writeFile(corrupt,'not an image');
  await writeFile(large,'');
  await truncate(large,80*1024*1024+1);
  const out=join(dir,'bad');
  for(const other of [small,corrupt,large,join(dir,'missing.png')]){
    const r=run(preview,other,out);
    assert.equal(r.status,2);
    assert.doesNotMatch(r.stderr,/PRIVATE_INVALID|missing\.png/);
    await assert.rejects(readFile(join(out,'pair.json')),{code:'ENOENT'});
  }
  for(const opts of [['--max-channel-delta','256'],['--threshold','NaN'],['--threshold','0','--threshold','1']]){
    assert.equal(run(preview,exported,out,...opts).status,2);
    await assert.rejects(readFile(join(out,'pair.json')),{code:'ENOENT'});
  }
}));

test('regular-file input and new output only, private filenames excluded',()=>temporary(async dir=>{
  const privateFile=join(dir,'PRIVATE_PROJECT.png');
  const bytes=await readFile(preview);
  await writeFile(privateFile,bytes);
  const out=join(dir,'clean');
  assert.equal(run(privateFile,exported,out).status,0);
  assert.doesNotMatch(await readFile(join(out,'pair.json'),'utf8'),/PRIVATE_PROJECT|\.png"/);
  assert.deepEqual(await readFile(privateFile),bytes);
  const existing=join(dir,'existing');
  await mkdir(existing);await writeFile(join(existing,'pair.json'),'KEEP');
  assert.equal(run(privateFile,exported,existing).status,2);
  assert.equal(await readFile(join(existing,'pair.json'),'utf8'),'KEEP');
  const link=join(dir,'link.png');
  try{await symlink(privateFile,link);}
  catch(e){if(process.platform==='win32'&&['EPERM','EACCES'].includes(e.code))return;throw e;}
  assert.equal(run(link,exported,join(dir,'linked')).status,2);
  await assert.rejects(readFile(join(dir,'linked','pair.json')),{code:'ENOENT'});
}));
