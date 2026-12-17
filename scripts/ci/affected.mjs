// Which e2e suites a pull request needs (ci.yml, job `changes`). Lint, typecheck, the unit tests
// and the DB roles job always run in full; only the slow e2e suites are selected here.
//
// Fail closed: a path no rule knows selects EVERY suite, and a diff that cannot be computed fails
// the job. A push to main always runs everything: the release gate (release.yml) reads that run.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** `web` is the full browser matrix; `webReal` only its journeys against the real API + worker. */
export const SUITES = ['web', 'webReal', 'webkit', 'lighthouse', 'admin', 'api', 'worker', 'db'];

const SITE = ['web', 'webkit', 'lighthouse'];
// The flow suite (e2e/flow) imports api and worker sources; it runs inside the `worker` entry.
const BACKEND = ['api', 'worker', 'webReal'];

/** First match wins. The lists follow the workspace dependencies in the package.json files. */
const RULES = [
  [/^(docs|design|\.claude)\//, []],
  [/\.md$/, []],
  // Unit test files: nothing imports them, and the unit job always runs.
  [/^apps\/(web|admin)\/src\/.*\.test\.tsx?$/, []],
  [/^apps\/(api|worker)\/src\/.*(?<!\.e2e-spec)(?<=\.spec)\.ts$/, []],
  [/^packages\/[^/]+\/.*(?<!\.e2e)\.test\.tsx?$/, []],
  // The DB e2e suite applies the production grants, and so does the admin login one of the api.
  [/^deploy\/postgres\//, ['api', 'db']],
  // Checked by the jobs that always run (roles, env names, preflight stubs) or only at release.
  [/^deploy\//, []],
  [/^\.github\/workflows\/(release|security)\.yml$/, []],
  [/^\.github\/(audit-allowlist\.json|scripts\/)/, []],
  [/^apps\/web\//, SITE],
  [/^apps\/admin\//, ['admin']],
  [/^apps\/api\//, BACKEND],
  [/^apps\/worker\//, ['worker', 'webReal']],
  [/^e2e\/flow\//, ['worker']],
  [/^packages\/db\//, ['db', ...BACKEND]],
  [/^packages\/ui\//, [...SITE, 'admin']],
  // `db`: its seed e2e test reads the uz and ru catalogs from disk.
  [/^packages\/i18n\//, [...SITE, 'admin', 'api', 'worker', 'db']],
  [/^packages\/shared\//, SUITES],
];

/** @param {string[]} files @returns {Set<string>} */
export function affectedSuites(files) {
  const suites = new Set();
  for (const file of files) {
    const rule = RULES.find(([pattern]) => pattern.test(file));
    for (const suite of rule ? rule[1] : SUITES) suites.add(suite);
  }
  return suites;
}

const WEB_SHARDS = 8;
const ADMIN_SHARDS = 2;
const API_SHARDS = 2;

const shards = (count) => Array.from({ length: count }, (_, i) => `${i + 1}/${count}`);

/** The job matrices and flags ci.yml reads. @param {Set<string>} suites */
export function plan(suites) {
  const backend = [];
  if (suites.has('api')) {
    for (const shard of shards(API_SHARDS)) {
      backend.push({ name: `api ${shard}`, filters: '--filter=api', args: `--shard=${shard}` });
    }
  }
  if (suites.has('worker')) {
    const filters = '--filter=worker --filter=@repo/flow-e2e';
    backend.push({ name: 'worker + flow', filters, args: '' });
  }
  if (suites.has('db')) backend.push({ name: 'db', filters: '--filter=@repo/db', args: '' });

  let web = [];
  if (suites.has('web')) web = shards(WEB_SHARDS).map((s) => ({ name: s, args: `--shard=${s}` }));
  else if (suites.has('webReal')) web = [{ name: 'real-api', args: '--project=real-api' }];

  return {
    backend,
    web,
    admin: suites.has('admin') ? shards(ADMIN_SHARDS) : [],
    webkit: suites.has('webkit'),
    lighthouse: suites.has('lighthouse'),
  };
}

function main() {
  const base = process.env.GITHUB_BASE_REF;
  let suites = new Set(SUITES);
  if (process.env.GITHUB_EVENT_NAME === 'pull_request' && !base) {
    throw new Error('GITHUB_BASE_REF is empty on a pull request');
  }
  // A pull request onto another branch runs everything: when its base is changed to main later,
  // GitHub keeps its green checks and does not run CI again for the larger diff.
  if (process.env.GITHUB_EVENT_NAME === 'pull_request' && base === 'main') {
    // --no-renames: a moved file counts at its old and at its new path.
    const range = `origin/${base}...HEAD`;
    const diff = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', range], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const files = diff.split('\0').filter(Boolean);
    suites = affectedSuites(files);
    console.log(`${files.length} changed files`);
  }
  console.log(`e2e suites: ${[...suites].join(', ') || 'none'}`);
  const lines = Object.entries(plan(suites)).map(
    ([key, value]) => `${key}=${JSON.stringify(value)}`,
  );
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
