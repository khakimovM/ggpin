type Source = Readonly<Record<string, string | undefined>>;

/** A OneDrive root and the variable it came from (refusals name the variable, never the value). */
export interface SelftestOneDriveRoot {
  readonly name: string;
  readonly path: string;
}

/**
 * OneDrive roots for the staging folder of `ton:selftest --record` (S12, Q-15): Windows sets these
 * variables, and the staging folder must not lie inside any of them. The same list the Fragment
 * recorder reads; each root then passes the same text checks (cli/local-paths.ts, SA L-4). Lives
 * in config/ because it reads the process environment; the values are compared, never printed.
 */
export function tonSelftestOneDriveRoots(source: Source = process.env): SelftestOneDriveRoot[] {
  const roots = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].map((name) => ({
    name,
    path: source[name] ?? '',
  }));
  return roots.filter((root) => root.path.trim() !== '');
}
