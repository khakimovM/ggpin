import ts from 'typescript';
import { HOLE } from './order-write-scan-sql.js';

// The syntax helpers of order-write-scan.ts (split to keep each file under 300
// lines, 9B-M round 3 CR #4). Nothing here decides what is reviewed; it only reads the tree.

/** Prisma delegate methods that only read: an access through them is not a write. */
export const READ_METHODS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

/** Every other delegate method writes rows (update, updateMany, upsert, create, createMany, …). */
export const WRITE_METHODS = new Set([
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'create',
  'createMany',
  'createManyAndReturn',
  'delete',
  'deleteMany',
]);

/** Keys of a nested relation write (`orders: { update: … }`). */
export const NESTED_WRITE_KEYS = new Set([...WRITE_METHODS, 'connectOrCreate', 'set']);

/** Calls that send SQL text: Prisma's raw API and pg's own `client.query` / `pool.query`. */
export const RAW_CALLS = new Set([
  '$executeRaw',
  '$executeRawUnsafe',
  '$queryRaw',
  '$queryRawUnsafe',
  'query',
]);

/** The source with every comment replaced by spaces (line breaks kept, offsets unchanged). */
export function blankComments(sf: ts.SourceFile): string {
  const text = sf.text;
  const chars = text.split('');
  const seen = new Set<number>();
  const blank = (pos: number) => {
    for (const range of ts.getLeadingCommentRanges(text, pos) ?? []) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      for (let i = range.pos; i < range.end; i += 1) if (chars[i] !== '\n') chars[i] = ' ';
    }
  };
  const visit = (node: ts.Node) => {
    blank(node.pos);
    if (node.kind === ts.SyntaxKind.JSDoc) return;
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return chars.join('');
}

export function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

/** The SQL text a node spells, with `HOLE` for every part the scan cannot read. */
export function sqlText(node: ts.Node): string {
  const literal = literalText(node);
  if (literal !== null) return literal;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((s) => HOLE + s.literal.text).join('');
  }
  if (ts.isTaggedTemplateExpression(node)) return sqlText(node.template);
  if (ts.isParenthesizedExpression(node)) return sqlText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return sqlText(node.left) + sqlText(node.right);
  }
  return HOLE;
}

/** `x.name` or `x['name']`: the member name, `null` for a computed `x[key]`. */
export function memberName(node: ts.Node): string | null | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return literalText(node.argumentExpression);
  return undefined;
}

/** The key a property name spells: `to`, `'to'`, `['to']`; `null` for a computed `[k]`. */
export function propertyKey(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return literalText(name.expression);
  return literalText(name);
}

export function objectProperty(obj: ts.Node | undefined, key: string): ts.Expression | undefined {
  if (obj === undefined || !ts.isObjectLiteralExpression(obj)) return undefined;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propertyKey(p.name) === key) return p.initializer;
  }
  return undefined;
}

/** Every `status:` value written anywhere inside `node` (`-` when there is none). */
export function statusValues(node: ts.Node | undefined, sf: ts.SourceFile): string {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return '<dynamic>';
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && propertyKey(n.name) === 'status') {
      found.push(n.initializer.getText(sf));
    } else if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'status') {
      found.push(n.name.text);
    } else if (ts.isSpreadAssignment(n)) {
      found.push('<spread>');
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found.length === 0 ? '-' : found.join('|');
}

/**
 * A spread may set `key`: true unless it is an object literal (or `c ? {…} : {…}` of them) whose
 * own properties visibly do not include `key` and hold no further spread.
 */
function spreadMaySet(expr: ts.Expression, key: string): boolean {
  if (ts.isParenthesizedExpression(expr)) return spreadMaySet(expr.expression, key);
  if (ts.isConditionalExpression(expr))
    return spreadMaySet(expr.whenTrue, key) || spreadMaySet(expr.whenFalse, key);
  if (!ts.isObjectLiteralExpression(expr)) return true;
  return expr.properties.some((p) => {
    if (ts.isSpreadAssignment(p)) return spreadMaySet(p.expression, key);
    if (p.name === undefined) return true;
    const name = propertyKey(p.name);
    return name === null || name === key;
  });
}

/**
 * The `to:` of a writer call: a literal status, or `dynamic`. A spread AFTER `to` may override
 * it (`{ to: 'DELIVERED', ...o }`), so that is `dynamic` too (round 3 CR #3), unless the spread is
 * a literal that visibly holds no `to` (`...(admin ? { actor: 'admin' } : { actor: 'system' })`).
 */
export function targetOf(call: ts.CallExpression): string {
  const arg = call.arguments[1];
  if (arg === undefined || !ts.isObjectLiteralExpression(arg)) return 'dynamic';
  // The last `to` wins in an object literal (`{ to: 'A', to }` is `to`), so read the last one.
  let at = -1;
  arg.properties.forEach((p, i) => {
    if (p.name !== undefined && propertyKey(p.name) === 'to') at = i;
  });
  if (at < 0) return 'dynamic';
  // A later spread or computed `[k]` name may set `to` again (round 4 CR #4).
  const later = arg.properties.slice(at + 1);
  const mayReset = (p: ts.ObjectLiteralElementLike) =>
    ts.isSpreadAssignment(p)
      ? spreadMaySet(p.expression, 'to')
      : p.name === undefined || propertyKey(p.name) === null;
  if (later.some(mayReset)) return 'dynamic';
  const to = arg.properties[at];
  const text = to !== undefined && ts.isPropertyAssignment(to) ? literalText(to.initializer) : null;
  return text ?? 'dynamic';
}

export function enclosingFunction(node: ts.Node, sf: ts.SourceFile): ts.Node | undefined {
  for (let n = node.parent; n !== undefined && n !== sf; n = n.parent) {
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n))
      return n;
    if (ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) return n;
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      (ts.isVariableDeclaration(n.parent) ||
        ts.isPropertyAssignment(n.parent) ||
        ts.isPropertyDeclaration(n.parent))
    )
      return n;
  }
  return undefined;
}

export function functionName(fn: ts.Node | undefined): string {
  if (fn === undefined) return '<module>';
  if (ts.isConstructorDeclaration(fn)) return 'constructor';
  const named = ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) ? fn.parent : fn;
  const name = (named as { name?: ts.Node }).name;
  if (name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))) return name.text;
  return '<anonymous>';
}

/** The text is a tagged template, or (inside parentheses / `+`) the argument of a raw SQL call. */
export function isSqlContext(n: ts.Node): boolean {
  let child: ts.Node = n;
  let p = n.parent;
  while (ts.isParenthesizedExpression(p) || ts.isBinaryExpression(p)) {
    child = p;
    p = p.parent;
  }
  if (ts.isTaggedTemplateExpression(p)) return true;
  if (!ts.isCallExpression(p) || !p.arguments.some((a) => a === child)) return false;
  const callee = p.expression;
  const name = ts.isIdentifier(callee) ? callee.text : memberName(callee);
  return name !== null && name !== undefined && RAW_CALLS.has(name);
}

/** The relation fields of type `Order` / `Order[]` / `Order?` in a Prisma schema. */
export function orderRelations(schema: string): Set<string> {
  return new Set(
    [...schema.matchAll(/^[ \t]+(\w+)[ \t]+Order(?:\[\]|\?)?(?=\s|$)/gm)].map((m) => m[1] ?? ''),
  );
}

/** The script kind of a production file: .js/.mjs/.cjs are JavaScript, the rest TypeScript. */
export function scriptKindOf(file: string): ts.ScriptKind {
  return /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

/** The identifier is a declaration's name, or the original-name side of an import / export. */
export function isDeclarationOrModuleName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isFunctionDeclaration(p) && p.name === id) return true;
  return ts.isImportSpecifier(p) || ts.isExportSpecifier(p);
}

/** The identifier names an alias where it is declared or assigned, not where it is used. */
export function isAliasDeclaration(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isVariableDeclaration(p) || ts.isParameter(p)) return p.name === id;
  if (ts.isBindingElement(p)) return p.name === id || p.propertyName === id;
  if (ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) return p.name === id;
  if (ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) return p.name === id;
  return (
    ts.isBinaryExpression(p) && p.left === id && p.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * `x.order` (or an alias of it) used in a way that cannot pass the value anywhere else. With
 * `bindable`, a binding to a plain name also counts: that name is tracked as an alias, and its
 * own uses are checked with `bindable = false` (round 4 CR #2: an alias of an alias is unknown).
 */
export function keepsInSight(n: ts.Node, bindable: boolean): boolean {
  const p = n.parent;
  // `x.order.update(…)`, `x.order.userId`: the access itself is checked as a delegate use.
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n)
    return true;
  // `x.order(id)`: a method named `order`; a Prisma delegate is an object, never callable.
  if (ts.isCallExpression(p) && p.expression === n) return true;
  // `const o = x.order`, or `o = x.order;` as a statement of its own (its value goes nowhere else).
  // A field or property target (`this.o = x.order`, `h.d = x.order`) is not followed: unknown.
  if (bindable && ts.isVariableDeclaration(p) && p.initializer === n)
    return ts.isIdentifier(p.name);
  if (
    ts.isBinaryExpression(p) &&
    p.right === n &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return bindable && ts.isIdentifier(p.left) && ts.isExpressionStatement(p.parent);
  // `x.order !== null`, `!x.order`: a test, the value goes nowhere.
  if (ts.isBinaryExpression(p) && COMPARISONS.has(p.operatorToken.kind)) return true;
  return ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken;
}
