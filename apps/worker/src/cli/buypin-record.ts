import { writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { recordBuypin } from './buypin-record-flow';

// Entry of `npm run buypin:record` (owner only; docs/suppliers/buypin.md). No secret is printed.
recordBuypin({
  argv: process.argv.slice(2),
  execArgv: process.execArgv,
  fetch: (url, init) => fetch(url, init),
  writeFile: (path, text) => writeFileSync(path, text, { flag: 'wx', mode: 0o600 }),
  print: (line) => process.stderr.write(`buypin-record: ${line}\n`),
  pause: (ms) => pause(ms),
}).then(
  (code) => process.exit(code),
  () => {
    // The file exists already, or a bug: never the error text (it could carry a path or more).
    process.stderr.write('buypin-record: failed (does the --out file exist already?)\n');
    process.exit(1);
  },
);
