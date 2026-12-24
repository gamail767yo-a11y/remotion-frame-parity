import assert from 'node:assert/strict';
import { mkdir,mkdtemp,realpath,rm,symlink,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArguments,parseConfig,readConfig,resolveBrowserExecutable } from '../src/config.js';

const standard = {
  schema_version:1,entry:'root.tsx',preview_entry:'Component.tsx',composition_id:'Demo-A',frames:[0,8,24],
};
const rejected:[string,unknown,RegExp][] = [
  ['empty manifest',null,/JSON object/],
  ['manifest array',[],/JSON object/],
  ['unknown manifest key',{...standard,framess:[]},/unknown field/],
  ['version omitted',{...standard,schema_version:undefined},/schema_version/],
  ['unknown version',{...standard,schema_version:2},/schema_version/],
  ['string version',{...standard,schema_version:'1'},/schema_version/],
  ['absolute entry',{...standard,entry:'/tmp/source.tsx'},/entry must/],
  ['entry traversal',{...standard,entry:'sub/../../root.tsx'},/entry must/],
  ['remote preview',{...standard,preview_entry:'https://host/app.ts'},/preview_entry must/],
  ['Windows absolute entry',{...standard,entry:'C:/root.ts'},/entry must/],
  ['entry has newline',{...standard,entry:'root\n.tsx'},/entry must/],
  ['entry unsupported extension',{...standard,entry:'root.html'},/entry must/],
  ['entry trailing whitespace',{...standard,entry:'root.tsx '},/entry must/],
  ['ID empty',{...standard,composition_id:''},/composition_id/],
  ['ID selector-shaped',{...standard,composition_id:'Project[x]'},/composition_id/],
  ['ID too long',{...standard,composition_id:'x'.repeat(101)},/composition_id/],
  ['frames empty',{...standard,frames:[]},/frames/],
  ['frames duplicate',{...standard,frames:[0,1,0]},/frames/],
  ['frames too many',{...standard,frames:Array.from({length:49},(_,i)=>i)},/frames/],
  ['frames negative',{...standard,frames:[-1]},/frames/],
  ['frames fractional',{...standard,frames:[0.5]},/frames/],
  ['frames strings',{...standard,frames:['0']},/frames/],
  ['frames nonfinite',{...standard,frames:[Infinity]},/frames/],
  ['frames upper bound',{...standard,frames:[1_000_001]},/frames/],
  ['props root must be object',{...standard,input_props:[]},/JSON object/],
  ['props reject reserved nested key',{...standard,input_props:JSON.parse('{"x":{"__proto__":true}}')},/reserved/],
  ['props reject undefined',{...standard,input_props:{x:undefined}},/JSON object/],
  ['props reject excessive array size',{...standard,input_props:{items:Array(4097).fill(0)}},/too complex/],
  ['props reject deep tree',{...standard,input_props:{n:JSON.parse('['.repeat(18)+'0'+']'.repeat(18))}},/too complex/],
  ['invalid tolerance type',{...standard,tolerance:null},/JSON object/],
  ['unknown tolerance field',{...standard,tolerance:{maximum:0.1}},/unknown field/],
  ['threshold below zero',{...standard,tolerance:{threshold:-0.12}},/threshold/],
  ['ratio above one',{...standard,tolerance:{max_changed_ratio:1.01}},/max_changed_ratio/],
  ['ratio numeric-string',{...standard,tolerance:{max_changed_ratio:'0.2'}},/max_changed_ratio/],
  ['timeout too short',{...standard,timeout_ms:100},/timeout_ms/],
  ['timeout too long',{...standard,timeout_ms:120001},/timeout_ms/],
  ['timeout fractional',{...standard,timeout_ms:510.1},/timeout_ms/],
];
for (const [name,input,message] of rejected) test('config rejects '+name,()=>assert.throws(()=>parseConfig(input),message));

test('config fills threshold / ratio / timeout defaults and zeros are valid',()=>{
  assert.deepEqual(parseConfig(standard).tolerance,{threshold:0.1,max_changed_ratio:0});
  assert.deepEqual(parseConfig({...standard,tolerance:{threshold:0,max_changed_ratio:1},timeout_ms:500}).tolerance,{threshold:0,max_changed_ratio:1});
  assert.equal(parseConfig(standard).timeout_ms,15000);
});

test('config retains meaningful frame order and exact nested props',()=>{
  const props={value:'render',list:[null,true,{n:0.05}]};
  const parsed=parseConfig({...standard,frames:[24,0,8],input_props:props});
  assert.deepEqual(parsed.frames,[24,0,8]);
  assert.deepEqual(parsed.input_props,props);
  assert.notEqual(parsed.input_props,props);
});
test('config accepts boundary frame IDs',()=>assert.deepEqual(parseConfig({...standard,frames:[0,1_000_000]}).frames,[0,1_000_000]));

test('CLI help and version are standalone requests',()=>{
  assert.deepEqual(parseArguments(['--help']),{kind:'help'});
  assert.deepEqual(parseArguments(['-V']),{kind:'version'});
  assert.throws(()=>parseArguments(['--help','x.json']),/manifest/);
});
test('CLI pins one output path and preserves spaces',()=>{
  assert.deepEqual(parseArguments(['project.json','--out','my report']),{kind:'run',manifest:'project.json',out:'my report'});
  assert.equal((parseArguments(['project.json']) as {out:string}).out,'frame-parity-report');
});
test('CLI rejects unknown flags and missing or duplicate operands',()=>{
  for(const args of [[],['file','--write','x'],['f','--out'],['f','--out','x','--out','x'],['f','--out','--help']]) {
    assert.throws(()=>parseArguments(args));
  }
});

async function workspace(body:(directory:string)=>Promise<void>):Promise<void> {
  const dir = await mkdtemp(join(tmpdir(),'frame-config-'));
  try { await body(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}

test('readConfig resolves source entries relative to manifest, not CWD',()=>workspace(async (dir)=>{
  await writeFile(join(dir,'root.tsx'),'// synthetic');
  await writeFile(join(dir,'Component.tsx'),'// synthetic');
  const file=join(dir,'project.json');
  await writeFile(file,JSON.stringify(standard));
  const config=await readConfig(file);
  assert.equal(config.entry,await realpath(join(dir,'root.tsx')));
  assert.equal(config.preview_entry,await realpath(join(dir,'Component.tsx')));
}));

test('readConfig rejects a preview symlink escaping manifest folder',()=>workspace(async (dir)=>{
  const project=join(dir,'project');
  await mkdir(project);
  await writeFile(join(project,'root.tsx'),'// local');
  await writeFile(join(dir,'outside.tsx'),'// outside');
  await symlink(join(dir,'outside.tsx'),join(project,'Component.tsx'));
  await writeFile(join(project,'manifest.json'),JSON.stringify(standard));
  await assert.rejects(readConfig(join(project,'manifest.json')),/preview_entry must resolve/);
}));

test('readConfig rejects source directories even if extension looks valid',()=>workspace(async(dir)=>{
  await mkdir(join(dir,'root.tsx'));
  await writeFile(join(dir,'manifest.json'),JSON.stringify(standard));
  await assert.rejects(readConfig(join(dir,'manifest.json')),/entry must resolve/);
}));

test('readConfig rejects malformed UTF-8 and oversized manifests',()=>workspace(async(dir)=>{
  const file=join(dir,'project.json');
  await writeFile(file,Buffer.from([0x7b,0xff,0x7d]));
  await assert.rejects(readConfig(file),/UTF-8 JSON/);
  await writeFile(file,Buffer.alloc(64*1024+1,32));
  await assert.rejects(readConfig(file),/64 KiB/);
}));

test('readConfig rejects missing files and directories as manifests',()=>workspace(async(dir)=>{
  await assert.rejects(readConfig(join(dir,'not-there')),/not found/);
  await assert.rejects(readConfig(dir),/regular file/);
}));

test('browser override leaves default only when not set',async()=>{
  assert.equal(await resolveBrowserExecutable(undefined),undefined);
  assert.equal(await resolveBrowserExecutable(''),undefined);
  await assert.rejects(resolveBrowserExecutable('bin/chromium'),/absolute/);
});

test('browser override must be an executable file',()=>workspace(async(dir)=>{
  const file=join(dir,'fake-chromium');
  await writeFile(file,'#!/bin/sh\n',{mode:0o600});
  await assert.rejects(resolveBrowserExecutable(file),/executable file/);
  if (process.platform === 'win32') {
    const fakeExe = join(dir,'fake-chromium.exe');
    await writeFile(fakeExe,'not a portable executable');
    await assert.rejects(resolveBrowserExecutable(fakeExe),/executable file/);
    // A renamed MZ stub is not sufficient either.
    const stub = Buffer.alloc(128);
    stub.writeUInt16LE(0x5a4d, 0);
    stub.writeUInt32LE(64, 0x3c);
    await writeFile(fakeExe,stub);
    await assert.rejects(resolveBrowserExecutable(fakeExe),/executable file/);
  }
  await assert.rejects(resolveBrowserExecutable(dir),/executable file/);
  assert.equal(await resolveBrowserExecutable(process.execPath),await realpath(process.execPath));
}));

test('CLI backend is explicit and works before or after an output option',()=>{
  for(const args of [
    ['a.json','--backend','web','--out','out'],
    ['a.json','--out','out','--backend','web'],
  ]) assert.deepEqual(parseArguments(args),{kind:'run',manifest:'a.json',backend:'web',out:'out'});
  assert.throws(()=>parseArguments(['a.json','--backend','mystery']),/server\|web/);
});
test('web metadata supplies exact axes and a duration without changing frame numbering',()=>{
  const metadata={width:480,height:270,fps:24,duration_in_frames:25};
  const result=parseConfig({...standard,web_metadata:metadata});
  assert.deepEqual(result.web_metadata,metadata);
  assert.deepEqual(result.frames,[0,8,24]);
});
test('web metadata rejects dimensions, FPS and durations outside supported domains',()=>{
  const valid={width:480,height:270,fps:24,duration_in_frames:25};
  assert.throws(()=>parseConfig({...standard,web_metadata:{...valid,width:4097}}),/dimensions/);
  assert.throws(()=>parseConfig({...standard,web_metadata:{...valid,fps:0}}),/FPS/);
  assert.throws(()=>parseConfig({...standard,web_metadata:{...valid,duration_in_frames:24}}),/within/);
  assert.throws(()=>parseConfig({...standard,web_metadata:{...valid,name:'unused'}}),/unknown field/);
});
