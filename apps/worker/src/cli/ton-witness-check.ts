import { witnessCheckMain } from '../ton/ton-witness-check-flow';

// One-off check that a tonapi key works (SA L-3), for the owner only, on the VPS in the keytool
// container with the worker's env (deploy/vps/SECRETS-TONAPI.md 3b): the STAGED key is mounted
// read-only at /run/ggpin-witness/key and named by -e TON_WITNESS_API_KEY_FILE. Two GETs of tonapi's
// masterchain head: a random token first (must be refused: the negative control), then the key. It
// prints both statuses and verdicts, the key's source (staged/secret, no path) and the result, never
// the key or an answer. Exit 0 = RESULT=PASSED, 1 = anything else, 2 = the env or a key file is
// refused. Only on exit 0 with source=staged does the runbook move the staged key in place (3b);
// the old key is revoked only after that.

witnessCheckMain({
  fetch: (url, init) => fetch(url, init),
  write: (line) => process.stderr.write(`ton-witness-check: ${line}\n`),
}).then(
  (code) => process.exit(code),
  () => {
    process.stderr.write('ton-witness-check: unexpected error\n');
    process.exit(2);
  },
);
