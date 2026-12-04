// The SQL half of order-write-scan.ts (9B-M round 4): the statement patterns, a small SQL
// tokenizer and the migration scan. A heuristic against accidental writes, not an adversarial
// guarantee: the real guarantee is the p9 S10 DB trigger (owner, 2026-11-29).

/**
 * A placeholder for an interpolated `${…}` or a non-literal operand of a SQL string: a
 * private-use character, which no SQL text of ours contains.
 */
export const HOLE = '';

// UPDATE / INSERT INTO / DELETE FROM / MERGE INTO on the Order table, in any spelling PostgreSQL
// accepts: ONLY, a `public.` / `"public".` schema, quoted or not, any case, any whitespace.
const WRITE_HEAD = String.raw`\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\s+(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?`;
export const RAW_ORDER_WRITE = new RegExp(String.raw`${WRITE_HEAD}"?order"?(?![\w"$])`, 'i');
/** The same statement whose table is interpolated: the scan cannot read it. */
export const RAW_DYNAMIC_WRITE = new RegExp(`${WRITE_HEAD}${HOLE}`, 'i');
/** A write whose table is a Unicode-escaped identifier (`U&"\0072der"`): unreadable as text. */
export const RAW_UNICODE_WRITE = new RegExp(`${WRITE_HEAD}U&"`, 'i');

type Dollar = 'code' | 'string';

/** The end of a `/* … *\/` comment at `i` (PostgreSQL nests them), or -1 when it never ends. */
function blockCommentEnd(sql: string, i: number): number {
  let depth = 0;
  for (let j = i; j < sql.length;) {
    if (sql.startsWith('/*', j)) {
      depth += 1;
      j += 2;
    } else if (sql.startsWith('*/', j)) {
      depth -= 1;
      j += 2;
      if (depth === 0) return j;
    } else j += 1;
  }
  return -1;
}

/** The end of a quoted run opened at `i` (`'…'` with `''`, `E'…'` with `\`, `"…"` with `""`). */
function quotedEnd(sql: string, i: number, quote: string, backslash: boolean): number {
  for (let j = i + 1; j < sql.length; j += 1) {
    if (backslash && sql[j] === '\\') j += 1;
    else if (sql[j] === quote) {
      if (sql[j + 1] !== quote) return j + 1;
      j += 1;
    }
  }
  return -1;
}

/**
 * The SQL with comments blanked and string literals emptied, identifiers kept: `'--'` inside a
 * string no longer starts a comment and `UPDATE/**\/"Order"` reads as `UPDATE "Order"`. A dollar
 * quote is either a body read as code (`DO $$ … $$`) or a string (round 4 CR #3: callers try both).
 * Anything unterminated is kept as written from there on (never hide what follows).
 */
export function sqlCode(sql: string, dollar: Dollar): string {
  let out = '';
  for (let i = 0; i < sql.length;) {
    const rest = sql.slice(i, i + 2);
    let end: number;
    let keep = false;
    if (rest === '--') {
      const eol = sql.indexOf('\n', i);
      end = eol < 0 ? sql.length : eol;
    } else if (rest === '/*') end = blockCommentEnd(sql, i);
    else if (sql[i] === "'") {
      const e = /(?:^|[^\w$])[eE]$/.test(sql.slice(Math.max(0, i - 2), i));
      end = quotedEnd(sql, i, "'", e);
    } else if (sql[i] === '"') {
      end = quotedEnd(sql, i, '"', false);
      keep = true;
    } else if (sql[i] === '$') {
      const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i))?.[0];
      if (tag !== undefined && dollar === 'code') {
        out += ' ';
        i += tag.length;
        continue;
      }
      if (tag !== undefined) {
        const close = sql.indexOf(tag, i + tag.length);
        end = close < 0 ? -1 : close + tag.length;
      } else {
        out += sql[i];
        i += 1;
        continue;
      }
    } else {
      out += sql[i];
      i += 1;
      continue;
    }
    if (end < 0) return out + sql.slice(i);
    out += keep ? sql.slice(i, end) : rest === '--' || rest === '/*' ? ' ' : "''";
    i = end;
  }
  return out;
}

/** The text as written and its two tokenized readings: a write in any of them counts. */
export function sqlReadings(sql: string): string[] {
  return [sql, sqlCode(sql, 'code'), sqlCode(sql, 'string')];
}

const ROUTINE = /^CREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|RULE)\s+([\w."]+)/gim;
const NEXT_STATEMENT = /^CREATE\s/gim;
// A PL/pgSQL assignment to NEW.status (`:=` or `=` at a statement start): a trigger rewriting it.
const NEW_STATUS_ASSIGN =
  /(?:^|;|\bBEGIN|\bTHEN|\bELSE|\bLOOP)\s*NEW\s*\.\s*"?status"?\s*:?=(?!=)/i;
// Dynamic SQL inside a routine (`EXECUTE format(…)`), not `EXECUTE FUNCTION` of a trigger.
const DYNAMIC_EXECUTE = /\bEXECUTE\s+(?!FUNCTION\b|PROCEDURE\b)/i;

/**
 * A migration's functions, procedures and rules that may write `Order` at run time (round 4
 * CR #6): a write statement, a NEW.status assignment or dynamic SQL in the routine. Data fixes
 * outside routines ran once, at migrate time, and are not listed. `<file> <KIND> <name>: <why>`.
 */
export function scanMigrationSql(file: string, text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(ROUTINE)) {
    const start = m.index;
    NEXT_STATEMENT.lastIndex = start + m[0].length;
    const next = NEXT_STATEMENT.exec(text);
    const body = text.slice(start, next === null ? text.length : next.index);
    const readings = sqlReadings(body);
    const label = `${file} ${(m[1] ?? '').toUpperCase()} ${m[2] ?? ''}`;
    if (readings.some((r) => RAW_ORDER_WRITE.test(r) || RAW_UNICODE_WRITE.test(r)))
      found.push(`${label}: writes Order`);
    else if (readings.some((r) => NEW_STATUS_ASSIGN.test(r)))
      found.push(`${label}: assigns NEW.status`);
    else if (sqlCode(body, 'code').match(DYNAMIC_EXECUTE) !== null)
      found.push(`${label}: dynamic SQL (EXECUTE)`);
  }
  return found;
}
