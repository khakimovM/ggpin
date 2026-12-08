// Where the Fragment recorder may read and write (fix rounds S-7, R-3, R-5, R-10). The rules moved
// unchanged to local-paths.ts in S12 (SA L-4), so `ton:selftest --record` uses the very same ones;
// this module keeps the recorder's imports as they were.

export * from './local-paths';
