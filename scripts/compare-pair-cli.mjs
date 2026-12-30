#!/usr/bin/env node
// npm installs a POSIX symlink or Windows shim; call the exported entry explicitly.
import {main} from './compare-pair.mjs';
process.exitCode=await main(process.argv.slice(2));
