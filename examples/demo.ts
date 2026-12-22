import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const usage = 'Usage: npm run demo -- [--fixed] [--out NEW_DIR]';
const args = process.argv.slice(2);
let fixed = false;
let output: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--fixed' && !fixed) fixed = true;
  else if (args[i] === '--out' && !output && args[i + 1] && !args[i + 1]!.startsWith('--')) {
    output = resolve(args[++i]!);
  } else if (args[i] === '--help') {
    console.log(usage);
    process.exit(0);
  } else {
    console.error(usage);
    process.exit(2);
  }
}

const manifestName = fixed ? 'matching' : 'drift';
const manifest = fileURLToPath(new URL('../../examples/basic/' + manifestName + '.json', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const out = output ?? join(await mkdtemp(join(tmpdir(), 'frameproof-demo-')), 'report');
console.log('FrameProof ' + manifestName + ' demo; expected exit ' + (fixed ? 0 : 1));
const child = spawn(process.execPath, [cli, manifest, '--out', out], { stdio: 'inherit' });
const [code, signal] = await once(child, 'close') as [number | null, NodeJS.Signals | null];
if (signal) console.error('FrameProof CLI ended with signal ' + signal + '; comparison incomplete.');
console.log('Report directory: ' + out);
process.exitCode = code ?? 2;
