#!/usr/bin/env node
// Convert an existing, local frame-parity receipt. No renderer or image reads.
import {constants} from 'node:fs';
import {lstat,open,writeFile} from 'node:fs/promises';

const MAX_BYTES=1024*1024;
const MAX_FRAMES=48;
const MAX_FRAME_INDEX=1_000_000;
const MAX_PIXELS=16*1024*1024;
const isObject=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const inUnit=v=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1;
const boundedInt=(v,min,max)=>Number.isSafeInteger(v) && v>=min && v<=max;
function invalid(){throw new Error('Invalid frame-parity report.');}

async function readReport(path){
  if (!(await lstat(path)).isFile()) invalid();
  const fd=await open(path,constants.O_RDONLY | (constants.O_NONBLOCK??0) | (constants.O_NOFOLLOW??0));
  try {
    const st=await fd.stat();
    if(!st.isFile() || st.size<1 || st.size>MAX_BYTES) invalid();
    const bytes=Buffer.allocUnsafe(st.size);
    let position=0;
    while(position<bytes.length){
      const {bytesRead}=await fd.read(bytes,position,bytes.length-position,position);
      if(!bytesRead) invalid();
      position+=bytesRead;
    }
    if((await fd.stat()).size!==st.size) invalid();
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }finally{await fd.close();}
}

/** Serialize only bounded numeric data and fixed vocabulary. Ignore all strings
 * from the source report (including composition id, error, paths and props).
 * Nothing from arbitrary source text is ever interpolated into XML.
 */
export function toJUnit(report){
  if(!isObject(report) || report.schema_version!==1 || ![0,1,2].includes(report.exit_code) ||
      !Array.isArray(report.frames) || report.frames.length>MAX_FRAMES ||
      (report.exit_code!==2&&Object.hasOwn(report,'error')) ||
      !isObject(report.tolerance) || !inUnit(report.tolerance.threshold) ||
      !inUnit(report.tolerance.max_changed_ratio)) invalid();
  const cap=report.tolerance.max_channel_delta;
  if(cap!==undefined&&!boundedInt(cap,0,255)) invalid();
  const seen=new Set();
  let failures=0;
  const cases=[];
  for(const f of report.frames){
    if(!isObject(f)||!boundedInt(f.frame,0,MAX_FRAME_INDEX)||seen.has(f.frame)||
       !boundedInt(f.width,1,MAX_PIXELS)||!boundedInt(f.height,1,MAX_PIXELS)||
       f.width*f.height>MAX_PIXELS||!boundedInt(f.changed_pixels,0,f.width*f.height)||
       !inUnit(f.changed_ratio)||f.changed_ratio!==f.changed_pixels/(f.width*f.height)||
       !['match','mismatch'].includes(f.status)) invalid();
    seen.add(f.frame);
    const maxDelta=f.exact_rgba?.max_channel_delta;
    if(f.exact_rgba!==undefined && !boundedInt(maxDelta,0,255)) invalid();
    if(cap!==undefined && !boundedInt(maxDelta,0,255)) invalid();
    const channelFailure=cap!==undefined&&maxDelta>cap;
    if(f.channel_limit_exceeded!==undefined&&f.channel_limit_exceeded!==channelFailure) invalid();
    if((f.changed_ratio>report.tolerance.max_changed_ratio||channelFailure)!==(f.status==='mismatch')) invalid();
    const metrics='status='+f.status+'; changed_ratio='+f.changed_ratio+'; changed_pixels='+f.changed_pixels+
      (maxDelta===undefined?'':'; max_channel_delta='+maxDelta)+
      (cap===undefined?'':'; channel_limit_exceeded='+channelFailure);
    const failure=f.status==='mismatch';
    if(failure) failures++;
    cases.push('<testcase classname="frame-parity" name="frame '+f.frame+'">'+
      (failure?'<failure message="'+(channelFailure?'Exact channel limit exceeded':'Changed area exceeded')+'"/>':'')+
      '<system-out>'+metrics+'</system-out></testcase>');
  }
  const errors=report.exit_code===2?1:0;
  if(!errors && (!cases.length || (report.exit_code===1)!==(failures>0))) invalid();
  if(errors) cases.push('<testcase classname="frame-parity" name="render verdict"><error message="No render verdict">Comparison incomplete; inspect the local report.</error></testcase>');
  return '<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<testsuite name="remotion-frame-parity" tests="'+cases.length+'" failures="'+failures+
    '" errors="'+errors+'" skipped="0">\n  '+cases.join('\n  ')+'\n</testsuite>\n';
}

export async function main(args){
  if(args.length!==3||args[1]!=='--out'||!args[0]||!args[2]){
    console.error('Usage: node scripts/report-junit.mjs REPORT.json --out NEW.xml');
    return 2;
  }
  try{
    const report=await readReport(args[0]);
    const xml=toJUnit(report);
    await writeFile(args[2],xml,{flag:'wx'});
    return report.exit_code;
  }catch{
    console.error('Could not convert the report or create a new XML file.');
    return 2;
  }
}

if(process.argv[1]){
  const {pathToFileURL}=await import('node:url');
  if(import.meta.url===pathToFileURL(process.argv[1]).href) process.exitCode=await main(process.argv.slice(2));
}
