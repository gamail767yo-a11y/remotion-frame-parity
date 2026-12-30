#!/usr/bin/env node
// Compare two user-supplied PNGs; never execute a composition or launch a browser.
import {constants} from 'node:fs';
import {copyFile,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compareFrameFiles} from '../dist/src/report.js';

const usage='Usage: node scripts/compare-pair.mjs PREVIEW.png EXPORT.png --out NEW_DIRECTORY [--threshold 0..1] [--max-changed-ratio 0..1] [--max-channel-delta 0..255]';
function parseArgs(args){
  if(args.length<4||!args[0]||!args[1]||args[0].startsWith('--')||args[1].startsWith('--')||(args.length-2)%2) throw new Error('invalid');
  const tolerance={threshold:0.1,max_changed_ratio:0};
  const seen=new Set();
  let out;
  for(let i=2;i<args.length;i+=2){
    const flag=args[i], value=args[i+1];
    if(seen.has(flag)||!value||value.startsWith('--')) throw new Error('invalid');
    seen.add(flag);
    if(flag==='--out'){out=value;continue;}
    if(!['--threshold','--max-changed-ratio','--max-channel-delta'].includes(flag)||!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('invalid');
    const n=Number(value);
    if(flag==='--max-channel-delta'){
      if(!Number.isInteger(n)||n<0||n>255) throw new Error('invalid');
      tolerance.max_channel_delta=n;
    }else{
      if(!Number.isFinite(n)||n<0||n>1) throw new Error('invalid');
      tolerance[flag==='--threshold'?'threshold':'max_changed_ratio']=n;
    }
  }
  if(!out) throw new Error('invalid');
  return {preview:args[0],exported:args[1],out,tolerance};
}

export async function main(args){
  if(args.length===1&&args[0]==='--help'){console.log(usage);return 0;}
  let options;
  try{options=parseArgs(args);}catch{
    console.error(usage);return 2;
  }
  let temp;
  try{
    temp=await mkdtemp(join(tmpdir(),'frameproof-png-pair-'));
    const result=await compareFrameFiles(0,options.preview,options.exported,temp,options.tolerance);
    const {frame:_unused,...comparison}=result;
    const exit_code=result.status==='match'?0:1;
    // Reserve a new directory only after both input PNGs have decoded and compared.
    await mkdir(options.out);
    await copyFile(join(temp,'0-diff.png'),join(options.out,'diff.png'),constants.COPYFILE_EXCL);
    if(result.exact_rgba?.peak){
      await copyFile(join(temp,'0-exact-zoom.png'),join(options.out,'exact-zoom.png'),constants.COPYFILE_EXCL);
    }
    await writeFile(join(options.out,'pair.json'),JSON.stringify({
      schema_version:1,scope:'provided_png_pair',capture_performed:false,
      tolerance:options.tolerance,comparison,exit_code,
    },null,2)+'\n',{flag:'wx'});
    console.log(exit_code===0?'PNG pair meets configured tolerance.':'PNG pair exceeds configured tolerance.');
    return exit_code;
  }catch{
    console.error('Unable to compare the PNG pair or create a new output directory. No verdict.');
    return 2;
  }finally{
    if(temp)try{await rm(temp,{recursive:true,force:true});}catch{
      console.error('Temporary diagnostic cleanup failed.');
      return 2;
    }
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.exitCode=await main(process.argv.slice(2));
}
