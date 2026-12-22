import assert from 'node:assert/strict';
import { access,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { buildDeltaZoom,inspectExactRGBA } from '../src/exact.js';
import { parseConfig } from '../src/config.js';
import { compareFrame,writeReport } from '../src/report.js';

const image=(w:number,h:number)=>{const p=new PNG({width:w,height:h});for(let i=0;i<p.data.length;i+=4)p.data.set([125,125,125,255],i);return p;};
const diff=(a:PNG,b:PNG)=>inspectExactRGBA(a.data,b.data,a.width,a.height);
const context=async(body:(dir:string)=>Promise<void>)=>{
  const dir=await mkdtemp(join(tmpdir(),'frame-parity-colors-'));
  try{await body(dir);}finally{await rm(dir,{recursive:true,force:true});}
};
async function save(dir:string,frame:number,a:PNG,b:PNG) {
 await writeFile(join(dir,frame+'-preview.png'),PNG.sync.write(a));
 await writeFile(join(dir,frame+'-export.png'),PNG.sync.write(b));
}
const config={schema_version:1,entry:'root.tsx',preview_entry:'Card.tsx',composition_id:'Demo',frames:[0]};

test('exact equal pixels have no bounding area or peak',()=>{
  const a=image(3,3);
  assert.deepEqual(diff(a,a),{different_pixels:0,max_channel_delta:0,bounds:null,peak:null});
});
test('exact point records integer coordinates and before/after channel bytes',()=>{
  const a=image(3,3),b=image(3,3);
  b.data[(2*3+1)*4+1]=122;
  assert.deepEqual(diff(a,b),{different_pixels:1,max_channel_delta:3,bounds:{x:1,y:2,width:1,height:1},peak:{x:1,y:2,channel:'G',preview:125,export:122}});
});
test('ties keep the first raster location and first channel',()=>{
  const a=image(3,2),b=image(3,2); b.data[1]=10;b.data[2]=10;b.data[20]=10;
  assert.deepEqual(diff(a,b).peak,{x:0,y:0,channel:'G',preview:125,export:10});
});
test('different pixel bounds use inclusive extents across axes',()=>{
  const a=image(5,4),b=image(5,4);b.data[(0*5+4)*4]=124;b.data[(3*5+1)*4+3]=250;
  assert.deepEqual(diff(a,b).bounds,{x:1,y:0,width:4,height:4});
  assert.equal(diff(a,b).different_pixels,2);
  assert.equal(diff(a,b).peak?.channel,'A');
});
test('exact diagnostics include hidden transparent RGB; perceptual mode need not',()=>context(async(dir)=>{
 const a=image(1,1),b=image(1,1);a.data.set([1,1,1,0]);b.data.set([200,1,1,0]);
 await save(dir,0,a,b);
 const report=await compareFrame(0,dir,{threshold:0,max_changed_ratio:0});
 assert.equal(report.status,'match');
 assert.equal(report.changed_pixels,0);
 assert.equal(report.exact_rgba?.max_channel_delta,199);
}));
test('unobserved dimensions fail before comparing decoded buffers',()=>{
 assert.throws(()=>inspectExactRGBA(new Uint8Array(4),new Uint8Array(4),0,1),/dimensions/);
 assert.throws(()=>inspectExactRGBA(new Uint8Array(4),new Uint8Array(0),1,1),/dimensions/);
});
test('channel gate catches three-level difference ignored by perceptual threshold',()=>context(async(dir)=>{
 const a=image(2,2),b=image(2,2);b.data[0]+=3;
 await save(dir,0,a,b);await save(dir,1,a,b);
 const baseline=await compareFrame(0,dir,{threshold:.1,max_changed_ratio:0});
 const strict=await compareFrame(1,dir,{threshold:.1,max_changed_ratio:0,max_channel_delta:2});
 assert.equal(baseline.status,'match');
 assert.equal(strict.changed_pixels,0);
 assert.equal(strict.status,'mismatch');
 assert.equal(strict.channel_limit_exceeded,true);
 assert.equal(strict.exact_rgba?.max_channel_delta,3);
}));
test('a limit exactly equal to the observed channel delta does not fail',()=>context(async(dir)=>{
 const a=image(1,1),b=image(1,1);b.data[0]+=3;await save(dir,0,a,b);
 const result=await compareFrame(0,dir,{threshold:.1,max_changed_ratio:0,max_channel_delta:3});
 assert.equal(result.status,'match');
 assert.equal(result.channel_limit_exceeded,false);
}));
test('channel gate never hides an otherwise failing area check',()=>context(async(dir)=>{
 const a=image(1,1),b=image(1,1);b.data[0]=0;await save(dir,0,a,b);
 const result=await compareFrame(0,dir,{threshold:0,max_changed_ratio:0,max_channel_delta:255});
 assert.equal(result.status,'mismatch');
 assert.equal(result.channel_limit_exceeded,false);
}));
test('configuration validates optional whole-channel threshold without changing defaults',()=>{
 assert.equal(parseConfig(config).tolerance.max_channel_delta,undefined);
 for(const v of [0,2,255]) assert.equal(parseConfig({...config,tolerance:{max_channel_delta:v}}).tolerance.max_channel_delta,v);
 for(const v of [-1,256,1.5,'2']) assert.throws(()=>parseConfig({...config,tolerance:{max_channel_delta:v}}),/max_channel_delta/);
});
test('zoom is bounded to available source pixels and makes delta legible',()=>{
 const a=image(1,1),b=image(1,1);b.data[0]+=3;
 const p=PNG.sync.read(buildDeltaZoom(a,b,diff(a,b).peak!));
 assert.equal(p.width,40);assert.equal(p.height,12);
 const rgb=(x:number)=>Array.from(p.data.subarray(x*4,x*4+4));
 assert.deepEqual(rgb(0),[125,125,125,255]);
 assert.deepEqual(rgb(14),[128,125,125,255]);
 assert.deepEqual(rgb(28),[96,64,28,255]);
});
test('identical capture does not invent a zoom image',()=>context(async(dir)=>{
 const a=image(1,1); await save(dir,0,a,a);
 const result=await compareFrame(0,dir,{threshold:.1,max_changed_ratio:0});
 await assert.rejects(access(join(dir,'0-exact-zoom.png')));
 assert.equal(result.exact_rgba?.different_pixels,0);
}));
test('actual report links only local zoom and labels skip/perceptual evidence separately',()=>context(async(dir)=>{
 const a=image(1,1),b=image(1,1);b.data[0]+=3;
 await save(dir,0,a,b);
 const tolerance={threshold:.1,max_changed_ratio:0,max_channel_delta:2};
 const result=await compareFrame(0,dir,tolerance);
 await writeReport(dir,{schema_version:1,composition_id:'Demo',backend:'web',exit_code:1,tolerance,frames:[result]});
 const html=await readFile(join(dir,'report.html'),'utf8');
 assert.match(html,/maximum channel delta 3 · channel cap 2 exceeded/);
 assert.match(html,/0-exact-zoom\.png/);
 assert.match(html,/multiplied by 32 for diagnosis, not for comparison/);
 assert.doesNotMatch(html,/<script|https?:\/\//);
}));

