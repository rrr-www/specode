/**
 * Loads through Node's require factory (`createRequire`): which calls refer
 * to the loader a name is bound to, and which directory their relative
 * specifiers resolve against. Reads masked code (literal contents blanked,
 * same offsets as the original). No AST: scopes are `{…}` blocks, parameter
 * lists and arrow bodies, read conservatively — where a re-binding is not
 * recognised, a call still counts as a load.
 * Pure module.
 */

import { paramBindings } from './param-bindings.js';

/** Optional-call spelling: `require?.('x')`; group 1 is the opening quote. */
export const CALL = String.raw`\s*(?:\?\.\s*)?\(\s*(['"\`])`;

export interface FactoryLoad {
  /** Offset of the opening quote of the loaded specifier. */
  readonly open: number;
  /** Directory relative specifiers resolve against, relative to the importing file's directory; null when unknown. */
  readonly base: string | null;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/** The require factory of `node:module`, by any receiver. */
const FACTORY_RE = /(?<![\w$])createRequire\s*\(/g;
/** `[const|let|var] name =` / `name: Type =` (optionally through a namespace) right before a factory call. */
const BOUND_NAME_RE = /(?:(?<![\w$.])(const|let|var)\s+)?(?<![\w$.])([\w$]+)\s*(?::\s*[\w$.]+\s*)?=\s*(?:[\w$]+\s*\.\s*)*$/;
const CALL_AFTER_RE = new RegExp(CALL, 'y');
/** What may follow a parameter list: an optional return type, then `=>` or a body. */
const AFTER_PARAMS_RE = /\s*(?::\s*[\w$.<>[\], |]+?)?\s*(=>|\{)/y;
const NOT_PARAMS_BEFORE = /(?<![\w$.])(?:if|while|for|switch|with)\s*$/;
/** A declaration in a `for (…)` head binds only inside that loop: not recognised, so not a shadow. */
const FOR_HEAD_BEFORE = /(?<![\w$.])for\s*(?:await\s*)?\(\s*$/;
/** The factory's argument names the importing file itself. */
const SELF_ARG = /^(?:import\s*\.\s*meta\s*\.\s*(?:url|filename)|__filename)$/;
const URL_ARG = /^new\s+URL\s*\(\s*(['"`])([^'"`$\\:]*)\1\s*,\s*import\s*\.\s*meta\s*\.\s*url\s*\)$/;

/** Index of the bracket closing the one at `open` in masked code, or -1. */
export function closingBracket(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    const c = code.charAt(i);
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if ((c === ')' || c === ']' || c === '}') && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** End of the expression starting at `k`: the first `,` / `;` at depth 0 or an unmatched closing bracket. */
function expressionEnd(code: string, k: number): number {
  let depth = 0;
  for (; k < code.length; k += 1) {
    const c = code.charAt(k);
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return k;
      depth -= 1;
    } else if (depth === 0 && (c === ',' || c === ';')) return k;
  }
  return code.length;
}

/** The innermost `{…}` block around `pos`, or the whole text. */
function enclosingBlock(code: string, pos: number): Span {
  let depth = 0;
  for (let k = pos - 1; k >= 0; k -= 1) {
    const c = code.charAt(k);
    if (c === '}') depth += 1;
    else if (c === '{' && depth-- === 0) {
      const close = closingBracket(code, k);
      return { start: k, end: close < 0 ? code.length : close };
    }
  }
  return { start: 0, end: code.length };
}

/** Body of the function whose parameter list or arrow ends at `k` (just past `)` or a bare parameter). */
function bodyAfter(code: string, k: number): Span | null {
  AFTER_PARAMS_RE.lastIndex = k;
  const m = AFTER_PARAMS_RE.exec(code);
  if (m === null) return null;
  let at = k + m[0].length;
  if (m[1] === '=>') {
    while (/\s/.test(code.charAt(at))) at += 1;
    if (code.charAt(at) !== '{') return { start: at, end: expressionEnd(code, at) };
    at += 1;
  }
  const close = closingBracket(code, at - 1);
  return { start: at - 1, end: close < 0 ? code.length : close };
}

/** Regions where `name` is bound to something else: functions taking it as a parameter, scopes re-declaring it. */
function shadows(code: string, name: string): Span[] {
  const out: Span[] = [];
  const word = name.replaceAll('$', String.raw`\$`);
  const named = new RegExp(String.raw`(?<![\w$])${word}(?![\w$])`);
  for (const m of code.matchAll(/\(/g)) {
    if (NOT_PARAMS_BEFORE.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;
    const close = closingBracket(code, m.index);
    if (close < 0) continue;
    const params = code.slice(m.index + 1, close);
    if (!named.test(params) || !paramBindings(params).has(name)) continue;
    const body = bodyAfter(code, close + 1);
    if (body !== null) out.push({ start: m.index, end: body.end });
  }
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])${word}\s*=>`, 'g'))) {
    const body = bodyAfter(code, m.index + name.length);
    if (body !== null) out.push({ start: m.index, end: body.end });
  }
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:const|let|var|function|class)\s+${word}(?![\w$])`, 'g'))) {
    if (!FOR_HEAD_BEFORE.test(code.slice(Math.max(0, m.index - 24), m.index))) out.push(enclosingBlock(code, m.index));
  }
  return out;
}

/** Resolution directory named by the factory's argument (original text), relative to the file's directory. */
function factoryBase(arg: string): string | null {
  const text = arg.trim();
  if (SELF_ARG.test(text)) return '.';
  const url = URL_ARG.exec(text)?.[2];
  if (url === undefined || url.startsWith('/')) return null;
  if (url === '' || url === '.' || url === '..' || /\/\.{0,2}$/.test(url)) return url === '' ? '.' : url;
  const slash = url.lastIndexOf('/');
  return slash < 0 ? '.' : url.slice(0, slash);
}

/** Calls of `name` that refer to the binding made at `decl` (a `const` / `let` is block-scoped). */
function boundCalls(code: string, name: string, decl: number, blockScoped: boolean): number[] {
  const scope = blockScoped ? enclosingBlock(code, decl) : { start: 0, end: code.length };
  const hidden = shadows(code, name).filter((s) => !(s.start <= decl && decl <= s.end) && s.start >= scope.start);
  const re = new RegExp(String.raw`(?<![\w$.])${name.replaceAll('$', String.raw`\$`)}${CALL}`, 'g');
  const opens: number[] = [];
  for (const hit of code.matchAll(re)) {
    if (hit.index < scope.start || hit.index > scope.end) continue;
    if (hidden.some((s) => s.start <= hit.index && hit.index <= s.end)) continue;
    opens.push(hit.index + hit[0].length - 1);
  }
  return opens;
}

/**
 * Loads through the require factory: called at once (`factory(url)('x')`) or
 * through the name its result is bound to (`const load = factory(url);
 * load('x')`), within that binding's scope. No data flow beyond that.
 * `require` itself may be the bound name (`const require = createRequire(…)`):
 * its calls in that scope are then factory loads, not plain `require` calls.
 */
export function factoryLoads(code: string, original: string): FactoryLoad[] {
  const loads: FactoryLoad[] = [];
  for (const hit of code.matchAll(FACTORY_RE)) {
    const open = hit.index + hit[0].length - 1;
    const close = closingBracket(code, open);
    if (close < 0) continue;
    const base = factoryBase(original.slice(open + 1, close));
    CALL_AFTER_RE.lastIndex = close + 1;
    const call = CALL_AFTER_RE.exec(code);
    if (call !== null) loads.push({ open: call.index + call[0].length - 1, base });
    const bound = BOUND_NAME_RE.exec(code.slice(Math.max(0, hit.index - 200), hit.index));
    const name = bound?.[2];
    if (bound === null || name === undefined) continue;
    const blockScoped = bound[1] === 'const' || bound[1] === 'let';
    for (const at of boundCalls(code, name, hit.index, blockScoped)) loads.push({ open: at, base });
  }
  return loads;
}
