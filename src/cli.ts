#!/usr/bin/env node
import { mkdir,realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { captureFrames,captureWebFrames } from './adapter.js';
import { parseArguments,readConfig,resolveBrowserExecutable } from './config.js';
import { compareFrame,writeReport,type Report } from './report.js';

const VERSION = '0.3.0';
const HELP = [
  'Remotion Frame Parity ' + VERSION,
  'Usage: remotion-frame-parity PROJECT.json [--out NEW_DIRECTORY] [--backend server|web]',
  '',
  'The default output directory is ./frame-parity-report. It must not exist.',
  'The default renderer is the canonical Remotion server renderer. The web backend is distinct.',
  'Set FRAMEPROOF_CHROMIUM to an absolute path to use an installed Chromium.',
  'Exit codes: 0 sampled frames match, 1 visual difference, 2 no verdict.',
].join('\n');

function detail(error:unknown):string {
  return error instanceof Error
    ? error.message.split('\n')[0].replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,300)
    : 'Unexpected error.';
}

async function main(argv:string[]):Promise<0|1|2> {
  const args = parseArguments(argv);
  if (args.kind === 'help') { console.log(HELP); return 0; }
  if (args.kind === 'version') { console.log(VERSION); return 0; }
  const config = await readConfig(args.manifest);
  const backend=args.backend??'server';
  const web=config.web_metadata;
  if(backend === 'web' && !web) throw new Error('--backend web requires web_metadata in the manifest.');
  const browserExecutable = await resolveBrowserExecutable(process.env.FRAMEPROOF_CHROMIUM);
  await mkdir(args.out).catch(()=>{throw new Error('Output must be a new directory with an existing parent.');});
  const out = await realpath(args.out);
  const report:Report = {
    schema_version:1,composition_id:config.composition_id,tolerance:config.tolerance,frames:[],exit_code:0,backend,
  };
  try {
    report.metadata = backend === 'web' && web
      ? await captureWebFrames(config,out,{width:web.width,height:web.height,fps:web.fps,durationInFrames:web.duration_in_frames},{browserExecutable})
      : await captureFrames(config,out,{browserExecutable});
    for (const frame of config.frames) {
      report.frames.push(await compareFrame(frame,out,config.tolerance));
    }
    if (report.frames.some(frame=>frame.status === 'mismatch')) report.exit_code=1;
  } catch (error) {
    report.error=detail(error);
    report.exit_code=2;
  }
  await writeReport(out,report);
  if (report.exit_code === 2) {
    console.error('No frame verdict: ' + report.error);
  } else {
    const matches = report.frames.filter(frame=>frame.status === 'match').length;
    console.log('[' + backend + '] ' + matches + ' matching, ' + (report.frames.length-matches) + ' mismatched frame(s)');
  }
  console.log('Report: ' + join(out,'report.html'));
  return report.exit_code;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error('remotion-frame-parity: ' + detail(error));
  process.exitCode = 2;
}
