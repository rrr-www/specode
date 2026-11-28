/**
 * Classify `codespec`/`specode hook stop` mentions inside a Claude Code hook
 * `command` string: which occurrences actually invoke the CLI, which only
 * mention it. Pure module — string in, offsets and kinds out.
 */

/** Words that may precede the invoked binary without changing what runs: launcher programs, their flags and `VAR=value` prefixes. `timeout`/`nice` are handled separately — `timeout` requires a duration; `nice` takes an optional adjustment. */
const LAUNCHER_WORD = /^(?:npx|pnpx|bunx|yarn|pnpm|env|sudo|doas|command|builtin|nohup|time|xargs|[A-Za-z_]\w*=\S*|-\S+)$/;
/** Programs that print their arguments instead of running them. */
const DISPLAY_WORD = /^(?:echo|printf)$/;
/** Unquoted shell control operators: a command containing one is a compound whose non-hook parts must be preserved. */
export const SHELL_OPS = /[;&|>\n`]|\$\(/;
const isWordStop = (ch: string): boolean => /[\s;&|<>()\n`'"]/.test(ch);

/**
 * Index of the first word in `words` that is not a launcher — i.e. the
 * command that would run (−1 when every word is a launcher prefix).
 * `timeout` takes flags and then one required duration; `nice` consumes an
 * adjustment only as a separate `-n ADJ` or `--adjustment ADJ` — `nice CMD`,
 * `nice -n5 CMD` and `nice --adjustment=5 CMD` leave the next word as the
 * command. Larger argument shapes end the chain and are reported as the
 * command, which keeps them manual.
 */
function commandIndexOf(words: readonly string[]): number {
  let i = 0;
  while (i < words.length) {
    const w = words[i] ?? '';
    if (w === 'timeout') {
      i++;
      while (i < words.length && /^-\S+$/.test(words[i] ?? '')) i++;
      if (i === words.length) return words.length; // `timeout` still needs a duration — the next word is it
      i++;
      continue;
    }
    if (w === 'nice') {
      i++;
      while (i < words.length && /^-\S+$/.test(words[i] ?? '')) {
        const flag = words[i] ?? '';
        i++;
        if (flag === '-n' || flag === '--adjustment') {
          if (i === words.length) return words.length; // `-n`/`--adjustment` takes the next word as its value
          i++;
          break;
        }
      }
      continue;
    }
    if (LAUNCHER_WORD.test(w)) {
      i++;
      continue;
    }
    return i;
  }
  return -1;
}

function commandWordOf(words: readonly string[]): string {
  const i = commandIndexOf(words);
  const w = i >= 0 && i < words.length ? (words[i] ?? '') : '';
  return w.split('/').pop() ?? '';
}

const leadWords = (c: string, from: number, to: number): string[] => c.slice(from, to).split(/\s+/).filter((w) => w !== '');

export interface HookCall {
  /** Offset of the binary token (`codespec`/`specode`) in the command string. */
  readonly at: number;
  /** Start of the word holding the token (the word is the basename plus any path prefix). */
  readonly wordStart: number;
  /**
   * `call` — an unquoted invocation in command position;
   * `exec` — a quoted string a shell runs (`sh -c '…'`, `eval '…'`);
   * `arg` — an unquoted argument of a command we cannot identify;
   * `literal` — a quoted mention, a filename, or a printed argument that never runs.
   */
  readonly kind: 'call' | 'exec' | 'arg' | 'literal';
}

/** Shell names whose `-c` option runs the following argument as a script. */
const SHELL_WORD = /^(?:sh|bash|dash|zsh|ksh|fish)$/;

/**
 * Walk a shell's option sequence (`words` are the tokens between the shell
 * name and the quoted candidate). Returns whether the next operand — the
 * quoted string — is the `-c` script: an option cluster containing `c` marks
 * it, every `o`/`O` letter consumes one following word as its option name
 * (bash parses `-oc pipefail` and `-co pipefail` alike), the long
 * `--rcfile`/`--init-file` consume one word too, `--` ends option parsing,
 * and any other operand ends it without a script.
 */
function quotedIsScript(opts: readonly string[]): boolean {
  let i = 0;
  let sawC = false;
  while (i < opts.length) {
    const o = opts[i] ?? '';
    if (o === '--') {
      i++;
      break;
    }
    if (!o.startsWith('-') && !o.startsWith('+')) break; // an operand, not the script
    if (o.startsWith('--')) {
      i += o === '--rcfile' || o === '--init-file' ? 2 : 1;
      continue;
    }
    const letters = o.slice(1);
    if (letters.includes('c')) sawC = true;
    i += 1 + (letters.match(/[oO]/g) ?? []).length;
  }
  return sawC && i === opts.length;
}

/**
 * Locate `<bin> hook stop` occurrences in a hook command, telling a real
 * invocation apart from text that merely mentions it: a mention inside a
 * quoted string or after a display command is a literal, a call quoted whole
 * (`sh -c '…'`) runs but cannot be rewritten safely, and only an unquoted
 * match whose word begins a command — bare `codespec`, an npx-style launcher
 * target or the package's own `.bin` shim — is verifiably replaceable.
 */
export function scanHookCalls(c: string, bin: 'specode' | 'codespec'): HookCall[] {
  const re = new RegExp(`(^|[\\s/'"\`])${bin}(\\s+hook\\s+stop)(?=[\\s;&|>'"\`]|$)`, 'g');
  const quotes: { start: number; end: number }[] = [];
  const seps: { at: number; ch: string }[] = [];
  let q: string | null = null;
  let qStart = 0;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i] ?? '';
    if (q !== null) {
      if (ch === q) {
        quotes.push({ start: qStart, end: i });
        q = null;
      } else if (ch === '\\' && q === '"') {
        i++;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      qStart = i;
      continue;
    }
    if (';&|\n`()<>'.includes(ch)) seps.push({ at: i, ch });
  }
  if (q !== null) quotes.push({ start: qStart, end: c.length });
  const beforeSep = (at: number) => seps.filter((s) => s.at < at).at(-1);
  return [...c.matchAll(re)].map((m) => {
    const at = m.index + (m[1]?.length ?? 0);
    const inq = quotes.find((s) => at > s.start && at < s.end);
    if (inq !== undefined) {
      if (at !== inq.start + 1) return { at, wordStart: at, kind: 'literal' as const };
      // A whole quoted string runs only when it is a script handed to a
      // shell or eval — `sh -c '…'`, `sh -c -- '…'`, `bash -cx "…"`,
      // `bash -o pipefail -c '…'`, `eval '…'`. Anything else is a literal
      // argument like `echo '…'`.
      const sep = beforeSep(inq.start);
      const words = leadWords(c, sep === undefined ? 0 : sep.at + 1, inq.start);
      const idx = commandIndexOf(words);
      const cmdBase = idx >= 0 && idx < words.length ? (words[idx]?.split('/').pop() ?? '') : '';
      const opts = idx < 0 ? [] : words.slice(idx + 1);
      const exec =
        (idx === words.length - 1 && cmdBase === 'eval') ||
        (SHELL_WORD.test(cmdBase) && quotedIsScript(opts));
      return { at, wordStart: at, kind: exec ? ('exec' as const) : ('literal' as const) };
    }
    let w = at;
    while (w > 0 && !isWordStop(c[w - 1] ?? '')) w--;
    const sep = beforeSep(w);
    if (sep?.ch === '>' || sep?.ch === '<') return { at, wordStart: w, kind: 'arg' as const }; // a redirect target
    const words = leadWords(c, sep === undefined ? 0 : sep.at + 1, w);
    const idx = commandIndexOf(words);
    if (idx === words.length) return { at, wordStart: w, kind: 'arg' as const }; // the match is a launcher's argument
    const cmd = idx < 0 ? '' : commandWordOf(words);
    if (cmd === '') return { at, wordStart: w, kind: 'call' as const };
    return { at, wordStart: w, kind: DISPLAY_WORD.test(cmd) ? ('literal' as const) : ('arg' as const) };
  });
}

/** The word at `at` invokes the CLI itself: bare name or the package's `node_modules/.bin` shim. */
export function isInstallablePath(c: string, call: HookCall): boolean {
  const head = c.slice(call.wordStart, call.at);
  return head === '' || head === 'node_modules/.bin/' || head.endsWith('/node_modules/.bin/');
}
