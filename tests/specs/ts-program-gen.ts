/**
 * Seeded generator of small TS / TSX programs that stress the line masker:
 * divisions next to regex literals, strings and templates holding comment
 * openers and quotes, postfix `!` / `++`, class members with string keys
 * glued to modifiers, comments, and (TSX) elements whose text holds quotes,
 * backticks, `//` and `/*`. One marker expression is placed somewhere in
 * every program. Most outputs parse; callers filter with the TypeScript
 * parser. Not a spec file: used by ts-lexer-regressions.spec.ts.
 */

export interface GeneratedProgram {
  readonly text: string;
  /** Offset of the marker in `text`. */
  readonly offset: number;
}

const BODY = ['//', '/*', '*/', "'", '"', '`', '/', ' ', 'a', '${', '}', '(', ')', '\\\\', '[', ']', '<', '>'];
const REGEX_BODY = ['a', "'", '"', '`', '[/]', '\\d', '\\/', '(a)', '[(]', '[)]', '{', '}', ' ', '*', '[*/]', '.', "[']", '<', '>'];
const TEXT = ["don't", "'", '"', '`', '//', '/*', '*/', 'https://x.y', ' ', 'a', ')', '(', '/', "it's", '-', ';', '=', ','];
const OPS = ['/', '/', '/', '*', '+', '-', '<', '>', '%', ',', '&&', '=== '];
const GAPS = ['', '', ' ', ' ', '\n', '  '];
const KEYS = ['k', "'//'", '"/*"', "'k'", "'*/'"];
const MODIFIERS = ['static', 'public', 'readonly', 'get', 'async', 'static get', 'declare'];
const COMMENTS = ['/* c */', "/* ' */", '/* ` */', '// c\n', "// don't\n", '/* //\n */'];

/** Build one program from `seed`; `marker` is the expression to plant, `jsx` adds elements. */
export function generateProgram(seed: number, marker: string, jsx: boolean): GeneratedProgram | null {
  let state = seed | 0 || 1;
  const rnd = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 1000003) / 1000003;
  };
  const int = (n: number): number => Math.floor(rnd() * n);
  const pick = (list: readonly string[]): string => list[int(list.length)] ?? '';
  const gap = (): string => pick(GAPS);
  let markerLeft = 1;

  const str = (): string => {
    const q = pick(["'", '"']);
    let body = '';
    for (let k = int(3); k >= 0; k--) {
      const part = pick([...BODY, marker.slice(1, -1)]);
      body += part === q ? `\\${q}` : part;
    }
    return q + body + q;
  };
  const template = (d: number): string => {
    let body = '';
    for (let k = int(3); k >= 0; k--) {
      const part = pick(BODY);
      if (part === '`') body += '\\`';
      else if (part === '${') body += d > 0 ? `\${${expr(d - 1)}}` : '$';
      else body += part;
    }
    return `\`${body}\``;
  };
  const regex = (): string => {
    let body = '';
    for (let k = int(3); k >= 0; k--) body += pick([...REGEX_BODY, marker.slice(1, -1)]);
    if (body.startsWith('*') || body.startsWith('/')) body = `a${body}`;
    return `/${body}/${pick(['', '', 'g', 'gi'])}`;
  };
  const element = (d: number): string => {
    const r = rnd();
    if (r < 0.15) return `<br${gap()}/>`;
    if (r < 0.25) return `<A b=${pick(['"x"', "'/*'", '"//"', "'`'"])}${d > 0 ? ` c={${expr(d - 1)}}` : ''} />`;
    const name = pick(['p', 'A', 'a.b']);
    const attr = int(6);
    const attrs = attr === 0 && d > 0 ? ` d={${expr(d - 1)}}` : (['', '', ' b="//"', " c='x'", '\n', ''][attr] ?? '');
    let kids = '';
    for (let k = int(4); k > 0; k--) {
      const q = rnd();
      if (q < 0.5) kids += pick([...TEXT, marker.slice(1, -1)]);
      else if (q < 0.8 && d > 0) kids += `{${expr(d - 1)}}`;
      else if (q < 0.9 && d > 0) kids += element(d - 1);
      else kids += '{/* c */}';
      if (rnd() < 0.2) kids += '\n';
    }
    return r < 0.35 ? `<>${kids}</>` : `<${name}${attrs}>${kids}</${name}>`;
  };
  const atom = (d: number): string => {
    if (markerLeft > 0 && rnd() < 0.25) {
      markerLeft -= 1;
      return marker;
    }
    const kind = int(jsx ? 24 : 20);
    if (kind >= 20) return element(d);
    if (kind <= 1) return pick(['a', 'b', 'x', 'of', 'yield', 'get', 'is']);
    if (kind === 2) return pick(['1', '1.', '.5', '0']);
    if (kind <= 4) return str();
    if (kind === 5) return template(d);
    if (kind <= 7) return regex();
    if (kind === 12) return `${pick(['x', 'a.b', 'f()', 'a[0]'])}!`;
    if (kind === 13) return pick(['i++', 'i--', '++i']);
    if (kind === 15) return `a.${pick(['b', 'return', 'if', 'in'])}`;
    if (d <= 0) return 'a';
    if (kind === 8) return `(${gap()}${expr(d - 1)}${gap()})`;
    if (kind === 9) return `[${expr(d - 1)}]`;
    if (kind === 10) return `f(${expr(d - 1)})`;
    if (kind === 11) return `a[${expr(d - 1)}]`;
    if (kind === 14) return pick(['!', 'typeof ', '-', 'void ', '!']) + atom(d - 1);
    if (kind === 16) return `{ k: ${expr(d - 1)} }`;
    if (kind === 17) return `(${gap()}) => ${expr(d - 1)}`;
    if (kind === 18) return `(${expr(d - 1)})${gap()}!`;
    return `function () {${statement(d - 1)}}`;
  };
  function expr(d: number): string {
    let out = atom(d);
    for (let k = int(3); k > 0; k--) out += gap() + pick(OPS) + gap() + atom(d);
    return out;
  }
  function statement(d: number): string {
    const e = (): string => expr(Math.max(0, d - 1));
    const kind = int(13);
    if (kind === 0) return `x = ${e()};`;
    if (kind === 1) return `if (${e()})${gap()}${e()};`;
    if (kind === 2) return `while (${e()})${gap()}${e()};`;
    if (kind === 3) return d > 0 ? `{${gap()}${statement(d - 1)}${gap()}}` : ';';
    if (kind === 4) return d > 0 ? `function f() {${gap()}${statement(d - 1)}${gap()}}` : ';';
    if (kind === 5) {
      const head = `class A { ${pick(MODIFIERS)}${pick(['', ' '])}${pick(KEYS)}`;
      return rnd() < 0.5 ? `${head} = ${e()} }` : `${head}() { return ${e()} } }`;
    }
    if (kind === 6) return `${e()};`;
    if (kind === 7) return pick(COMMENTS);
    if (kind === 8) return `function g(v: unknown): v is${pick(['', ' '])}${pick(KEYS)} { return ${e()} }`;
    if (kind === 9) return `const v = ${e()}${gap()};`;
    if (kind === 10) return `${e()}\n`;
    if (kind === 11) return `for (const a of ${e()})${gap()}${e()};`;
    return `do ${e()}; while (${e()})${gap()}${e()};`;
  }

  let text = '';
  for (let k = 1 + int(3); k > 0; k--) text += statement(2) + gap();
  if (markerLeft > 0) text += ` ; const h = ${marker};`;
  const offset = text.indexOf(marker);
  return text.indexOf(marker, offset + 1) < 0 ? { text, offset } : null;
}
