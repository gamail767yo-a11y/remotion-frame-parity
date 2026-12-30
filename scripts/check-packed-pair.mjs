import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const npm=process.env.npm_execpath;
assert.ok(npm,'Run through npm run test:packed');
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'frameproof-installed-pair-'));
const run=(cwd,argv,expected=0,env={})=>{
  const result=spawnSync(process.execPath,[npm,...argv],{
    cwd,env:{...process.env,...env},encoding:'utf8',timeout:180_000,
  });
  assert.equal(result.error,undefined);
  assert.equal(result.status,expected,result.stdout+'\n'+result.stderr);
  return result;
};
try{
  run(root,['pack','--pack-destination',temp]);
  const archive=join(temp,'remotion-frame-parity-0.4.0.tgz');
  await access(archive);
  const consumer=join(temp,'consumer');
  await mkdir(consumer);
  await writeFile(join(consumer,'package.json'),'{"name":"installed-pair-smoke","version":"0.0.0","private":true}\n');
  run(consumer,['install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',archive]);
  for(const bin of ['remotion-frame-parity','remotion-frame-parity-pair']){
    await access(join(consumer,'node_modules','.bin',bin+(process.platform==='win32'?'.cmd':'')));
  }
  const invoke=(bin,args,expected=0)=>run(consumer,['exec','--offline','--no','--',bin,...args],expected,{
    FRAMEPROOF_CHROMIUM:join(temp,'no-browser-installed'),
  });
  assert.equal(invoke('remotion-frame-parity',['--version']).stdout.trim(),'0.4.0');
  assert.match(invoke('remotion-frame-parity-pair',['--help']).stdout,/Usage: remotion-frame-parity-pair /);
  const fixture=(file)=>join(root,'proof','subtle-strict',file);
  const preview=fixture('8-preview.png'),exported=fixture('8-export.png');
  const info=join(consumer,'info'),strict=join(consumer,'strict'),bad=join(consumer,'bad');
  invoke('remotion-frame-parity-pair',[preview,exported,'--out',info]);
  invoke('remotion-frame-parity-pair',[preview,exported,'--out',strict,'--max-channel-delta','2'],1);
  for(const [out,status] of [[info,0],[strict,1]]){
    const r=JSON.parse(await readFile(join(out,'pair.json'),'utf8'));
    assert.equal(r.scope,'provided_png_pair');
    assert.equal(r.capture_performed,false);
    assert.equal(r.exit_code,status);
    assert.equal(r.comparison.exact_rgba.different_pixels,192);
    assert.equal(r.comparison.exact_rgba.max_channel_delta,3);
    assert.deepEqual((await readdir(out)).sort(),['diff.png','exact-zoom.png','pair.json']);
  }
  invoke('remotion-frame-parity-pair',[preview,join(temp,'missing.png'),'--out',bad],2);
  await assert.rejects(access(join(bad,'pair.json')),{code:'ENOENT'});
  console.log('Installed pair smoke passed: version, help, exact witness, exits 0/1/2; no browser setup.');
}finally{
  await rm(temp,{recursive:true,force:true});
}
