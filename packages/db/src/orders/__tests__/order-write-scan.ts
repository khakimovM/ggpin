import ts from 'typescript';
import {
  NESTED_WRITE_KEYS,
  RAW_CALLS,
  READ_METHODS,
  WRITE_METHODS,
  blankComments,
  enclosingFunction,
  functionName,
  isAliasDeclaration,
  isDeclarationOrModuleName,
  isSqlContext,
  keepsInSight,
  literalText,
  memberName,
  objectProperty,
  propertyKey,
  scriptKindOf,
  sqlText,
  statusValues,
  targetOf,
} from './order-write-scan-parts.js';
import {
  HOLE,
  RAW_DYNAMIC_WRITE,
  RAW_ORDER_WRITE,
  RAW_UNICODE_WRITE,
  sqlReadings,
} from './order-write-scan-sql.js';

export { orderRelations } from './order-write-scan-parts.js';
export { scanMigrationSql } from './order-write-scan-sql.js';

// The scanner behind terminal-refund-invariant.test.ts (9-B CR #3 / SA-6, CR #1 / SA F2 of 9B-M).
// It reads the TypeScript syntax tree, not the text: comments are never code (a `// … /* …` comment
// cannot swallow the next lines), a multi-line signature is still one function, and a string is only
// SQL when it is a string. Every way this codebase could write `Order` is a channel below; a write it
// cannot analyse is an `unknown` entry, and the test demands an empty `unknown` list (fail-closed).
//
// Syntax only, no TypeChecker (9B-M round 3 CR #2): a checker needs a Program over all four source
// roots with their tsconfig paths and the generated Prisma client, which is slow and memory-heavy for
// a unit test, and it still loses track through `unknown`/`any`. Instead every place where the Order
// delegate or a writer leaves plain sight (passed as a value, held in a field, named in a type) is
// an `unknown`: the scan does not need to follow the value, only to refuse what it cannot see.
//
// WHAT IT IS (9B-M round 4): a heuristic that catches ACCIDENTAL writes in review, not an
// adversarial guarantee. Code written to slip past it can (dynamic SQL built at run time, a DB
// function called by name, reflection). The real guarantee is the DB trigger of p9 S10, which
// refuses FAILED/CANCELLED without the refund ledger row in the same transaction (owner,
// 2026-11-29). Do not extend this scanner further; extend the trigger.

/** The two functions that move `Order.status` (the state machine in packages/db/src/orders). */
export const WRITERS = ['transitionOrder', 'applyTransition'] as const;
type Writer = (typeof WRITERS)[number];

export interface CallSite {
  readonly file: string;
  /** The nearest named function, method or `const f = () => …` around the call. */
  readonly fn: string;
  /** The writer's own name, also when the file imported it under an alias. */
  readonly writer: string;
  /** The literal `to:` status, or `dynamic` when the scan cannot read one. */
  readonly to: string;
  /** The function's code with comments blanked (the reviewed proofs match against it). */
  readonly body: string;
}

export interface ScanResult {
  readonly calls: CallSite[];
  /** `<file> <channel> status=<value>` for every write of an Order row. */
  readonly writes: string[];
  /** `<file>:<line> <why>`: a write the scan cannot read. The test demands none. */
  readonly unknown: string[];
}

function isWriter(name: string | null | undefined): name is Writer {
  return name !== null && name !== undefined && (WRITERS as readonly string[]).includes(name);
}

/**
 * Scans one file. `relations` are the Prisma relation fields whose type is `Order` (read from the
 * schema by the test), the keys of a nested write.
 */
export function scanSource(file: string, text: string, relations: ReadonlySet<string>): ScanResult {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file));
  const code = blankComments(sf);
  const calls: CallSite[] = [];
  const writes: string[] = [];
  const unknown: string[] = [];
  const at = (n: ts.Node) =>
    `${file}:${String(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)}`;
  // Names bound to the Order delegate (`const o = tx.order`, `const { order: o } = tx`).
  const aliases = new Set<string>();
  // Local names of the writers (`import { transitionOrder as move }`), mapped to the real name.
  const writerNames = new Map<string, Writer>(WRITERS.map((w) => [w, w]));
  const isOrderDelegate = (n: ts.Node): boolean => {
    if (memberName(n) === 'order') return true;
    if (ts.isIdentifier(n)) return aliases.has(n.text);
    if (ts.isPropertyAccessExpression(n)) return aliases.has(n.name.text);
    return false;
  };

  // Pass 1: aliases and writer imports, so a use above its binding is still seen in pass 2.
  const bind = (n: ts.Node) => {
    if (ts.isBindingElement(n) && ts.isIdentifier(n.name)) {
      const key = n.propertyName === undefined ? n.name.text : propertyKey(n.propertyName);
      if (key === 'order') aliases.add(n.name.text);
    }
    const assigned = ts.isVariableDeclaration(n)
      ? { target: n.name, value: n.initializer }
      : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? { target: n.left, value: n.right }
        : undefined;
    if (assigned?.value !== undefined && memberName(assigned.value) === 'order') {
      const target = assigned.target;
      if (ts.isIdentifier(target)) aliases.add(target.text);
      else if (ts.isPropertyAccessExpression(target)) aliases.add(target.name.text);
    }
    if (ts.isImportSpecifier(n) && n.propertyName !== undefined) {
      const original = n.propertyName.text;
      if (isWriter(original)) writerNames.set(n.name.text, original);
    }
    ts.forEachChild(n, bind);
  };
  bind(sf);

  const visit = (n: ts.Node) => {
    // Channel 1: writer calls (any receiver, any line layout, an imported alias too).
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) ? callee.text : memberName(callee);
      const writer = ts.isIdentifier(callee)
        ? writerNames.get(callee.text)
        : isWriter(name)
          ? name
          : undefined;
      if (writer !== undefined) {
        const fn = enclosingFunction(n, sf);
        const body = fn === undefined ? code : code.slice(fn.getStart(sf), fn.end);
        calls.push({ file, fn: functionName(fn), writer, to: targetOf(n), body });
      }
      // Channel 2: the delegate (`.order.update(`, `['order']['update'](`, an alias's `.update(`).
      const method = memberName(callee);
      if (
        method !== undefined &&
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
      ) {
        const receiver = callee.expression;
        if (isOrderDelegate(receiver)) {
          if (method === null) unknown.push(`${at(n)} computed method on the Order delegate`);
          else if (WRITE_METHODS.has(method)) {
            const args = n.arguments[0];
            const data =
              method === 'upsert'
                ? `${statusValues(objectProperty(args, 'create'), sf)}/${statusValues(objectProperty(args, 'update'), sf)}`
                : statusValues(objectProperty(args, 'data'), sf);
            writes.push(`${file} ${method} status=${data}`);
          } else if (!READ_METHODS.has(method)) {
            unknown.push(`${at(n)} unknown Order delegate method ${method}`);
          }
        } else if (
          ts.isElementAccessExpression(receiver) &&
          memberName(receiver) === null &&
          method !== null &&
          WRITE_METHODS.has(method)
        ) {
          // `tx[model].update(…)`: the model is not readable, so it may be Order.
          unknown.push(`${at(n)} write through a computed delegate`);
        }
      }
      // Channel 4: raw SQL, as a tagged template, a template or a string, any spelling of "Order".
      if (name !== null && name !== undefined && RAW_CALLS.has(name)) {
        const first = n.arguments[0];
        const sql = first === undefined ? HOLE : sqlText(first);
        if (sql === HOLE) unknown.push(`${at(n)} ${name} with a SQL text the scan cannot read`);
      }
    }
    // A writer re-exported under another name: its callers in other files would be invisible.
    if (ts.isExportSpecifier(n) && n.propertyName !== undefined) {
      const original = literalText(n.propertyName) ?? n.propertyName.getText(sf);
      if (writerNames.has(original) && n.name.getText(sf) !== original)
        unknown.push(`${at(n)} ${original} re-exported as ${n.name.getText(sf)}`);
    }
    // A writer used as a value (`const t = transitionOrder; t(…)`): its calls would be invisible.
    if (ts.isIdentifier(n) && writerNames.has(n.text) && !isDeclarationOrModuleName(n)) {
      const p = n.parent;
      const called = ts.isCallExpression(p) && p.expression === n;
      // `db.transitionOrder(…)` only; `const move = db.transitionOrder` is a value (round 4 CR #1).
      const member =
        ts.isPropertyAccessExpression(p) &&
        p.name === n &&
        ts.isCallExpression(p.parent) &&
        p.parent.expression === p;
      const typeName = ts.isTypeQueryNode(p) || ts.isQualifiedName(p);
      if (!called && !member && !typeName) unknown.push(`${at(n)} ${n.text} used as a value`);
    }
    if (ts.isElementAccessExpression(n) && isWriter(memberName(n))) {
      const p = n.parent;
      if (!(ts.isCallExpression(p) && p.expression === n))
        unknown.push(`${at(n)} ${memberName(n) ?? ''} used as a value`);
    }
    // The Order delegate as a value (an argument, a return, a field or parameter default, …),
    // whatever its receiver is called: its writes would happen out of sight (round 3 CR #2).
    // Only uses that cannot hand the delegate on are skipped: a member access or call on it, its
    // own binding (tracked as an alias), a comparison or a `!` test of it.
    if (memberName(n) === 'order' && !ts.isTypeQueryNode(n.parent) && !keepsInSight(n, true)) {
      unknown.push(`${at(n)} the Order delegate passed as a value \`${n.getText(sf)}\``);
    }
    // An alias (`const o = tx.order`, `const { order } = tx`) handed on in turn (round 4 CR #2).
    if (
      ts.isIdentifier(n) &&
      aliases.has(n.text) &&
      !isAliasDeclaration(n) &&
      !keepsInSight(n, false)
    )
      unknown.push(`${at(n)} an alias of the Order delegate passed as a value \`${n.text}\``);
    // The delegate named in a type: `PrismaClient['order']`, `typeof db.order`, `OrderDelegate`.
    if (ts.isIndexedAccessTypeNode(n) && ts.isLiteralTypeNode(n.indexType)) {
      const index = n.indexType.literal;
      if (ts.isStringLiteral(index) && index.text === 'order')
        unknown.push(`${at(n)} a type of the Order delegate \`${n.getText(sf)}\``);
    }
    if (ts.isTypeQueryNode(n) && /(^|\.)order$/.test(n.exprName.getText(sf).replace(/\s+/g, ''))) {
      unknown.push(`${at(n)} a typeof of the Order delegate \`${n.getText(sf)}\``);
    }
    if (ts.isTypeReferenceNode(n) && /\bOrderDelegate\b/.test(n.typeName.getText(sf))) {
      unknown.push(`${at(n)} an OrderDelegate-typed value`);
    }
    // Channel 3: nested writes through a relation (`orders: { update: … }`, `usedOrder: { … }`).
    if (ts.isPropertyAssignment(n) && relations.has(propertyKey(n.name) ?? '')) {
      const value = n.initializer;
      if (ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) {
          if (!ts.isPropertyAssignment(p)) continue;
          const op = propertyKey(p.name);
          if (op !== null && NESTED_WRITE_KEYS.has(op)) {
            writes.push(
              `${file} nested ${propertyKey(n.name) ?? ''}.${op} status=${statusValues(p.initializer, sf).replace('<dynamic>', '-')}`,
            );
          }
        }
      }
    }
    // Channel 4 (cont.): any SQL text in the file, wherever it is built (Prisma.sql, a const, …).
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateExpression(n) ||
      ts.isBinaryExpression(n)
    ) {
      const outer =
        ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
      const raw = outer ? '' : sqlText(n);
      // As written and tokenized: comments blanked, strings emptied (round 4 CR #3).
      const texts = sqlReadings(raw);
      const sql = texts.find((t) => RAW_ORDER_WRITE.test(t));
      if (sql !== undefined)
        writes.push(`${file} raw SQL ${sql.replace(/\s+/g, ' ').trim().slice(0, 40)}`);
      else if (texts.some((t) => RAW_UNICODE_WRITE.test(t)))
        unknown.push(`${at(n)} SQL write on a Unicode-escaped table name`);
      // An interpolated table only counts where the text is SQL for sure: a tagged template
      // (`Prisma.sql`, `$queryRaw`) or a raw call's argument. A log line `update ${id} failed` is not.
      else if (texts.some((t) => RAW_DYNAMIC_WRITE.test(t)) && isSqlContext(n))
        unknown.push(`${at(n)} SQL write on an interpolated table`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { calls, writes, unknown };
}
