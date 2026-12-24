import { constants } from 'node:fs';
import { access, open, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Config, Tolerance } from './types.js';

export const DEFAULT_TOLERANCE: Readonly<Tolerance> = Object.freeze({
  threshold: 0.1,
  max_changed_ratio: 0,
});
export const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_MANIFEST_BYTES = 64 * 1024;
const FRAME_LIMIT = 48;
const supported = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

type RecordValue = Record<string, unknown>;

export interface CliRun { kind: 'run'; manifest: string; out: string; backend?: 'server' | 'web'; }
export type CliOptions = CliRun | {kind:'help'} | {kind:'version'};

export function parseArguments(argv: string[]): CliOptions {
  if (argv.length === 1 && ['--help','-h'].includes(argv[0])) return {kind:'help'};
  if (argv.length === 1 && ['--version','-V'].includes(argv[0])) return {kind:'version'};
  const [manifest,...rest] = argv;
  if (!manifest || manifest.startsWith('-')) throw new Error('Provide one manifest JSON file. See --help.');
  const options:CliRun = {kind:'run',manifest,out:'frame-parity-report'};
  const seen=new Set<string>();
  for (let i=0;i<rest.length;i+=2) {
    const [flag,value]=[rest[i],rest[i+1]];
    if (seen.has(flag) || !value?.trim() || value.startsWith('-')) throw new Error('Duplicate option or missing value.');
    seen.add(flag);
    if (flag === '--out') options.out=value;
    else if (flag === '--backend' && (value === 'server' || value === 'web')) options.backend=value;
    else throw new Error('Use --out NEW_DIRECTORY or --backend server|web after the manifest.');
  }
  return options;
}

function record(value: unknown, field: string): RecordValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(value))) {
    throw new Error(field + ' must be a JSON object.');
  }
  return value as RecordValue;
}

function strictKeys(value: RecordValue, allowed: string[], field: string): void {
  if (Object.keys(value).some(key=>!allowed.includes(key))) throw new Error(field + ' has an unknown field.');
}

function unitInterval(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(field + ' must be a number between 0 and 1.');
  }
  return value;
}

function entryPath(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim() || value.length > 400 ||
      /[\\\u0000-\u001f\u007f]/.test(value) || isAbsolute(value) || value.includes(':') ||
      value.split('/').some(part => part === '..' || part === '') || !supported.has(extname(value))) {
    throw new Error(field + ' must be a supported local JavaScript/TypeScript file relative to the manifest.');
  }
  return value;
}

function assertJsonTree(root: RecordValue): void {
  let entries = 0;
  function visit(value: unknown, depth: number): void {
    if (++entries > 4096 || depth > 16) throw new Error('input_props is too complex.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (Array.isArray(value)) {
      for (const member of value) visit(member, depth + 1);
      return;
    }
    for (const [key, member] of Object.entries(record(value,'input_props'))) {
      if (['__proto__','constructor','prototype'].includes(key)) throw new Error('input_props contains a reserved property name.');
      visit(member, depth + 1);
    }
  }
  visit(root,0);
}

function parseWebMetadata(input:unknown):Config['web_metadata'] {
  if (input === undefined) return undefined;
  const obj=record(input,'web_metadata');
  strictKeys(obj,['width','height','fps','duration_in_frames'],'web_metadata');
  const {width,height,fps,duration_in_frames}=obj;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) || width<1 || height<1 || width>4096 || height>4096) {
    throw new Error('web_metadata dimensions must be whole numbers from 1 through 4096.');
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 ||
      typeof duration_in_frames !== 'number' || !Number.isSafeInteger(duration_in_frames) ||
      duration_in_frames < 1 || duration_in_frames > 1_000_001) {
    throw new Error('web_metadata needs a positive FPS and a valid duration_in_frames.');
  }
  return {width,height,fps,duration_in_frames};
}

export function parseConfig(input: unknown): Config {
  const obj = record(input,'manifest');
  strictKeys(obj,['schema_version','entry','preview_entry','composition_id','frames','input_props','tolerance','timeout_ms','web_metadata'],'manifest');
  if (obj.schema_version !== 1) throw new Error('schema_version must equal 1.');
  const entry = entryPath(obj.entry,'entry');
  const preview = entryPath(obj.preview_entry,'preview_entry');
  if (typeof obj.composition_id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(obj.composition_id)) {
    throw new Error('composition_id must be 1–100 letters, numbers or hyphens.');
  }
  if (!Array.isArray(obj.frames) || obj.frames.length === 0 || obj.frames.length > FRAME_LIMIT ||
      obj.frames.some(x=>!Number.isSafeInteger(x) || x < 0 || x > 1_000_000) ||
      new Set(obj.frames).size !== obj.frames.length) {
    throw new Error('frames must contain 1–48 unique integers from 0 through 1,000,000.');
  }
  const decimalFrames = obj.frames as number[];
  const props = obj.input_props === undefined ? {} : record(obj.input_props,'input_props');
  assertJsonTree(props);
  const tolerance = obj.tolerance === undefined ? {} : record(obj.tolerance,'tolerance');
  strictKeys(tolerance,['threshold','max_changed_ratio','max_channel_delta'],'tolerance');
  const delta = tolerance.max_channel_delta;
  if (delta !== undefined && (typeof delta !== 'number' || !Number.isInteger(delta) || delta < 0 || delta > 255)) {
    throw new Error('tolerance.max_channel_delta must be an integer from 0 through 255.');
  }
  const timeout = obj.timeout_ms === undefined ? DEFAULT_TIMEOUT_MS : obj.timeout_ms;
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 500 || timeout > 120_000) {
    throw new Error('timeout_ms must be an integer from 500 through 120,000.');
  }
  const web_metadata=parseWebMetadata(obj.web_metadata);
  if (web_metadata && decimalFrames.some(frame=>frame>=web_metadata.duration_in_frames)) {
    throw new Error('frames must be within the declared web_metadata duration.');
  }
  return {
    schema_version:1,entry,preview_entry:preview,composition_id:obj.composition_id,
    ...(web_metadata ? {web_metadata} : {}),
    frames:[...decimalFrames],input_props:structuredClone(props),timeout_ms:timeout,
    tolerance:{
      threshold:tolerance.threshold === undefined ? DEFAULT_TOLERANCE.threshold : unitInterval(tolerance.threshold,'tolerance.threshold'),
      ...(typeof delta === 'number' ? {max_channel_delta:delta} : {}),
      max_changed_ratio:tolerance.max_changed_ratio === undefined ? DEFAULT_TOLERANCE.max_changed_ratio : unitInterval(tolerance.max_changed_ratio,'tolerance.max_changed_ratio'),
    },
  };
}

function inProject(root: string, file: string): boolean {
  const rel = relative(root, file);
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

async function resolveEntry(root: string, input: string, field: string): Promise<string> {
  let file: string;
  try {
    file = await realpath(resolve(root,input));
    if (!inProject(root,file) || !supported.has(extname(file)) || !(await stat(file)).isFile()) {
      throw new Error('not local');
    }
  } catch {
    throw new Error(field + ' must resolve to a single local source file inside the manifest directory.');
  }
  return file;
}

export async function readConfig(manifest: string): Promise<Config> {
  const actual = await realpath(manifest).catch(()=>{throw new Error('Manifest file was not found.');});
  const handle = await open(actual,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    .catch(()=>{throw new Error('Could not open the manifest file.');});
  let raw: unknown;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) throw new Error('Manifest must be a regular file of at most 64 KiB.');
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const {bytesRead} = await handle.read(buffer,filled,buffer.length-filled,null);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    if (filled > MAX_MANIFEST_BYTES) throw new Error('Manifest must be at most 64 KiB.');
    try { raw = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,filled))); }
    catch { throw new Error('Manifest must be valid UTF-8 JSON.'); }
  } finally { await handle.close(); }
  const config = parseConfig(raw);
  const root = dirname(actual);
  config.entry = await resolveEntry(root,config.entry,'entry');
  config.preview_entry = await resolveEntry(root,config.preview_entry,'preview_entry');
  return config;
}

export async function resolveBrowserExecutable(input: string | undefined): Promise<string | undefined> {
  if (input === undefined || input === '') return undefined;
  if (!isAbsolute(input)) throw new Error('FRAMEPROOF_CHROMIUM must be an absolute browser executable path.');
  try {
    const path = await realpath(input);
    if (!(await stat(path)).isFile()) throw new Error('not a file');
    if (process.platform === 'win32') {
      // X_OK only checks existence on Windows. Check the native executable
      // format without launching an arbitrary path supplied by the user.
      if (extname(path).toLowerCase() !== '.exe') throw new Error('not a Windows executable');
      const file = await open(path, 'r');
      try {
        const header = Buffer.alloc(64);
        if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
            header.readUInt16LE(0) !== 0x5a4d) throw new Error('not a DOS header');
        const peOffset = header.readUInt32LE(0x3c);
        if (peOffset < header.length || peOffset > (await file.stat()).size - 4) throw new Error('not a PE header');
        const signature = Buffer.alloc(4);
        if ((await file.read(signature, 0, signature.length, peOffset)).bytesRead !== signature.length ||
            signature.readUInt32LE(0) !== 0x00004550) throw new Error('not a PE image');
      } finally {
        await file.close();
      }
    } else {
      await access(path,constants.X_OK);
    }
    return path;
  } catch {
    throw new Error('FRAMEPROOF_CHROMIUM did not point to an executable file.');
  }
}
