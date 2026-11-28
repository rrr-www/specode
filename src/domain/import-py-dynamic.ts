/**
 * The module a Python dynamic import names (`importlib.import_module(name,
 * package)`, `__import__(name, …)`), given its lone string-literal first
 * argument. A relative name resolves against the `package` argument, never
 * silently against the calling file: a literal package gives an absolute
 * dotted name, `__package__` keeps the name relative to the caller, anything
 * else is not statically known. Pure module.
 */

const PACKAGE_LITERAL = /^(?:package\s*=\s*)?(['"])([\w.]+)\1$/;
const CALLER_PACKAGE = /^(?:package\s*=\s*)?__package__$/;

/** Original text of the argument after the `,` at `comma` (masked `code` decides where it ends). */
function nextArgument(code: string, original: string, comma: number): string {
  let depth = 0;
  let k = comma + 1;
  for (; k < code.length; k += 1) {
    const c = code.charAt(k);
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (c === ',' && depth === 0) break;
  }
  return original.slice(comma + 1, k).trim();
}

/** `rel` (leading dots) inside the dotted `pkg`, or null when it climbs above the top-level package. */
function resolveInPackage(rel: string, pkg: string): string | null {
  const rest = rel.replace(/^\.+/, '');
  const parts = pkg.split('.');
  const up = rel.length - rest.length - 1;
  if (up >= parts.length) return null;
  const head = parts.slice(0, parts.length - up).join('.');
  return rest === '' ? head : `${head}.${rest}`;
}

/**
 * Module named by a dynamic import whose first argument is the literal
 * `name`, closed at `close`; `importModule` tells `import_module` from
 * `__import__`. Null when it cannot be known statically.
 */
export function pyDynamicSpecifier(
  code: string,
  original: string,
  close: number,
  name: string,
  importModule: boolean,
): string | null {
  if (!name.startsWith('.')) return name;
  // `__import__` takes a level argument instead; a dotted name is an error there.
  if (!importModule) return null;
  const comma = code.slice(close + 1).search(/\S/) + close + 1;
  if (code.charAt(comma) !== ',') return null;
  const pkg = nextArgument(code, original, comma);
  if (CALLER_PACKAGE.test(pkg)) return name;
  const literal = PACKAGE_LITERAL.exec(pkg)?.[2];
  return literal === undefined ? null : resolveInPackage(name, literal);
}
