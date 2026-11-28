/**
 * TS/JS line masker: blanks string/template/regex literal contents and
 * comments so code patterns never fire inside literals, while `${…}`
 * interpolations stay visible as code. Output keeps the input's length and
 * every column, so callers can map offsets back to the original text.
 *
 * Where a `/` can be read as a regex literal or as division and neither
 * reading is impossible, both are followed (across lines if need be): a
 * character is blanked only when every reading blanks it, and comment text is
 * collected from every reading. Ambiguity therefore costs false positives,
 * never a hidden escape hatch.
 * Pure module.
 */

import type { LineParts } from './scan-text.js';
import { regexEnds } from './ts-slash.js';
import { absorb, sameMode } from './ts-state.js';
import type { LineScan, Reading, TsState } from './ts-state.js';
import { step } from './ts-step.js';

export type { TsState } from './ts-state.js';

export interface TsLineParts extends LineParts {
  /**
   * More readings were alive than the masker follows, so one was dropped and
   * `code` may hide real code. Callers that gate on the mask should treat the
   * line as unverifiable. Per caller: escape-hatch detection reports such an
   * added line (ESCAPE_HATCH, "too complex to verify"); boundary extraction
   * and mutant generation use the mask as is (see import-extract `mask`) —
   * the first because escape-hatch detection (when enabled) already flags
   * every such added line, the second because a hidden site only means
   * fewer mutants.
   */
  readonly uncertain?: true;
}

/** Readings followed at once; ordinary code needs one, a forked `/` two. */
const MAX_READINGS = 8;

/** Fold a reading that reached the same position and mode as another into the earlier of the two. */
function mergeTwin(live: Reading[], r: Reading): boolean {
  const k = live.findIndex((o) => o !== r && o.i === r.i && sameMode(o.st, r.st));
  const twin = live[k];
  if (twin === undefined) return false;
  const at = live.indexOf(r);
  const [keep, drop, gone] = k < at ? [twin, r, at] : [r, twin, k];
  absorb(keep, drop);
  live.splice(gone, 1);
  return true;
}

function earliest(live: readonly Reading[], first: Reading): Reading {
  let r = first;
  for (const o of live) if (o.i < r.i) r = o;
  return r;
}

/** At the end of a line, keep one reading per mode. */
function settle(live: Reading[]): void {
  for (let a = 0; a < live.length; a++) {
    for (let b = live.length - 1; b > a; b--) {
      const [x, y] = [live[a], live[b]];
      if (x === undefined || y === undefined || !sameMode(x.st, y.st)) continue;
      absorb(x, y);
      live.splice(b, 1);
    }
  }
}

/** The line with every character no reading kept visible replaced by a space. */
function render(line: string, shown: Uint8Array): string {
  if (shown.length === 0 || shown.indexOf(0) < 0) return line;
  const out: string[] = [];
  let mode = shown[0];
  let start = 0;
  for (let i = 1; i < shown.length; i += 1) {
    if (shown[i] === mode) continue;
    out.push(mode === 1 ? line.slice(start, i) : ' '.repeat(i - start));
    mode = shown[i];
    start = i;
  }
  out.push(mode === 1 ? line.slice(start) : ' '.repeat(line.length - start));
  return out.join('');
}

export function scanTsLine(line: string, st: TsState): TsLineParts {
  if (st.prev === undefined) {
    // Start of input, or the caller restarted the scan: nothing optional carries over.
    delete st.alts;
    delete st.jsxStack;
    delete st.parens;
  }
  const x: LineScan = {
    line,
    shown: new Uint8Array(line.length),
    comments: [],
    regexEnd: regexEnds(line),
    unclosed: new Map(),
    flagEnds: new Map(),
    room: true,
    uncertain: false,
    textComment: false,
  };
  const first: Reading = { st, i: 0, inWord: false, lastPunct: -2 };
  const live: Reading[] = [first];
  for (const alt of st.alts ?? []) live.push({ st: alt, i: 0, inWord: false, lastPunct: -2 });
  for (;;) {
    const r = live.length > 1 ? earliest(live, first) : first;
    if (live.length > 1 && mergeTwin(live, r)) continue;
    if (r.i >= line.length) break;
    x.room = live.length < MAX_READINGS;
    const other = step(x, r);
    if (other !== undefined) live.push(other);
  }
  settle(live);
  if (live.length > 1) st.alts = live.slice(1).map((r) => r.st);
  else delete st.alts;
  const parts = { code: render(line, x.shown), comments: x.comments.join('\n') };
  return x.uncertain ? { ...parts, uncertain: true } : parts;
}
