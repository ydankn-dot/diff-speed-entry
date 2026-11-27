// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// The answer is make.fun's own patch of { old, new } (the rule is stated in
// the kit's RULES.txt and in the house baseline's vendor/makefun-diff/index.js
// header): lines are cut after every "\n"; the common prefix is kept, then
// the common suffix of what is left; between them Myers's greedy search runs
// (deletion preferred when a deletion and an insertion reach the same point,
// no edge-diagonal pruning, every run of equal lines followed as far as it
// goes), and the patch is written with 3 kept lines of context around each
// change run, hunks merged across at most 6 kept lines, deletions before
// insertions in each run.
//
// This module computes exactly that script, but without the reference's
// per-step path objects: lines are interned to small integers (one shared
// table for both texts, so equal lines share an id and compare as ints), and
// the search keeps only the furthest old-line count reached on each diagonal
// per d (the V trace, one Int32Array row per d). The script is then rebuilt
// by walking the trace backwards, re-deriving each step's choice from the
// same values the forward pass used, so the tie-breaks and the path are the
// reference's own. No clock, no randomness, no I/O, no network: the same
// input always returns the same string.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** One text's lines as integer ids: split on '\n', interned in `table`. */
function lineIds(parts, table, state) {
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const ids = new Int32Array(last + (bare ? 1 : 0));
  for (let i = 0; i < last; i++) ids[i] = idOf(parts[i], 1);
  if (bare) ids[last] = idOf(parts[last], 0);
  return ids;

  function idOf(s, nl) {
    let base = table.get(s);
    if (base === undefined) {
      base = state.next++;
      table.set(s, base);
    }
    // A line is its text plus whether it ends with '\n'; the flag keeps a
    // bare last line distinct from the same text with a newline.
    return base * 2 + nl;
  }
}

/**
 * The edit runs of the middle region A into B, as [kind, count] pairs in
 * order: the reference's greedy Myers search, replayed from its V trace.
 * Adjacent runs of one kind are merged, as the reference's path components
 * are; the caller adds the prefix/suffix KEEP runs itself, unmerged, as the
 * reference does.
 */
function myersRuns(A, B) {
  const N = A.length;
  const M = B.length;
  // Row 0: the snake from (0, 0) along diagonal 0.
  let x = 0;
  while (x < N && x < M && A[x] === B[x]) x++;
  // Rows are stored padded: the entry for diagonal k (j = (k + d) / 2) sits
  // at index j + 1, with -1 (no diagonal) at index 0 and index d + 2, so a
  // step's two candidates are always in bounds: the deletion candidate is
  // the previous row's diagonal k - 1 at index j, the insertion candidate
  // diagonal k + 1 at index j + 1. A candidate counts only while it stays
  // inside its text, and the deletion wins a tie.
  const rows = [new Int32Array([-1, x, -1])];
  let D = 0;
  let kEnd = 0;
  if (x !== N || x !== M) {
    let found = false;
    for (let d = 1; !found; d++) {
      const prev = rows[d - 1];
      const cur = new Int32Array(d + 3);
      cur[0] = -1;
      cur[d + 2] = -1;
      for (let j = 0, k = -d; j <= d; j++, k += 2) {
        const p = prev[j];
        const q = prev[j + 1];
        let xx;
        if (p >= 0 && p < N) {
          const xd = p + 1;
          xx = q >= 0 && q - k - 1 < M && q > xd ? q : xd;
        } else if (q >= 0 && q - k - 1 < M) {
          xx = q;
        } else {
          cur[j + 1] = -1;
          continue;
        }
        let y = xx - k;
        while (xx < N && y < M && A[xx] === B[y]) {
          xx++;
          y++;
        }
        cur[j + 1] = xx;
        if (xx === N && y === M) {
          D = d;
          kEnd = k;
          found = true;
          break;
        }
      }
      rows.push(cur);
      if (d > N + M) throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  // Walk the trace backwards: at (d, k) the step's edit is the candidate
  // the forward pass chose, and the snake after it is what is left of x.
  const rev = [];
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const row = rows[d];
    const prev = rows[d - 1];
    const j = (k + d) / 2;
    const xx = row[j + 1];
    const p = prev[j];
    const q = prev[j + 1];
    const delOk = p >= 0 && p < N;
    const insOk = q >= 0 && q - k - 1 < M;
    if (!delOk && !insOk) throw new Error('makefun-diff: the trace broke on the way back');
    const isDel = delOk && (!insOk || p + 1 >= q);
    const postX = isDel ? p + 1 : q;
    const snake = xx - postX;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    k = isDel ? k - 1 : k + 1;
  }
  const keep0 = rows[0][1];
  if (keep0 > 0) rev.push([KEEP, keep0]);
  // Reverse into forward order, merging runs of one kind.
  const mid = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = mid[mid.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else mid.push([r[0], r[1]]);
  }
  return mid;
}

/** A line of `parts` as the patch writes it: its op, the line, and '%' on a line of its own when it had no newline. */
function written(op, parts, i) {
  if (i < parts.length - 1) return op + parts[i] + '\n';
  return op + parts[i] + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const table = new Map();
  const state = { next: 0 };
  const a = lineIds(aParts, table, state);
  const b = lineIds(bParts, table, state);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...myersRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r[0] === KEEP) {
      o += r[1];
      p += r[1];
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r[0] === DELETE) {
      c.dels += r[1];
      o += r[1];
      deleted += r[1];
    } else {
      c.ins += r[1];
      p += r[1];
      inserted += r[1];
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, aParts, at));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, aParts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, bParts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, aParts, at));
  }
  return out.join('');
}
