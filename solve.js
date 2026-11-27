// A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// { old, new }: the makefun-diff/1 patch of the two texts. The rule, as the
// house baseline's vendor/makefun-diff/index.js states it in its header:
//
// - A text is cut after every "\n" (the only separator; "\r" is part of its
//   line) and a last line with no "\n" is a line too. Two lines are equal
//   only when they are the same code units, newline or its absence included.
// - The edit script keeps the common prefix of lines, then the common suffix
//   of the lines left; between them Myers's greedy search from the first
//   lines, which keeps on each diagonal the path reaching furthest into the
//   old text and, when a deletion and an insertion reach the same point,
//   takes the deletion's (jsdiff takes the insertion's), never moves past
//   either text's end, prunes no edge diagonal, and follows every run of
//   lines equal in both as far as it goes; the first path to reach both ends
//   is the script.
// - The patch is "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
//   then each hunk "@ os ol ns nl" and one line per line it covers ("=" kept,
//   "-" deleted, "+" inserted). Each run of changes lists its deletions
//   before its insertions and shows up to 3 kept lines before and after it,
//   and two runs at most 6 kept lines apart share a hunk. A line that ends
//   its text with no newline is written with one and followed by "%".
//   Identical texts are the first line alone.
//
// Speed, against the house baseline's object-per-path Myers: lines are
// interned to small integer ids (one Map for both texts, so equal lines get
// equal ids), so every comparison in the search is one integer compare; a
// cheap resync greedy first finds an upper bound U on the edit distance
// (a valid script, so U is never below the true distance D); the search
// then only walks diagonals that can still reach the end within U edits,
// |k - (n - m)| <= U - d, which cuts the search triangle roughly in half,
// keeps its furthest-reaching x per diagonal in one flat Int32Array (row d
// at offset d*d) with no allocation inside the search, carries the one
// diagonal value the next step needs in a register instead of re-reading
// it, and walks two diagonals per loop turn so the loads overlap; and the
// script is recovered by walking those rows back down, re-applying the
// same deletion-wins tie-break at every step and reading each snake's
// length off the two rows instead of re-walking lines, which reproduces
// the baseline's path exactly. Pruning is exact: any path the band cuts
// needs more than U edits to finish, so it cannot be part of a shortest
// script, and every shortest script stays inside the band. If the banded
// search ever failed to reach the end by depth U (which would mean the
// bound was wrong), the plain unpruned search below runs instead.
//
// The search's one scratch array is reused across calls (it is re-grown
// when a larger bound needs it). Nothing about a case is cached in it:
// every entry the search or the walk-back reads was written during that
// same call, so each case is still answered alone, from its own input.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The search's scratch array, reused across calls (see the header). */
let vCache = null;

/**
 * A text's lines as integer ids, interned through one Map shared by both
 * texts so the same line gets the same id in each. A line's id is its
 * interned base times two plus one when it is the text's last line without
 * a newline, so "foo\n" and a bare last line "foo" never share an id.
 * Returns the ids, the split parts (for rendering) and the line count.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const endsNL = text.length > 0 && text.charCodeAt(text.length - 1) === 10;
  const count = endsNL ? parts.length - 1 : text.length === 0 ? 0 : parts.length;
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const part = parts[i];
    let base = intern.get(part);
    if (base === undefined) {
      base = intern.size;
      intern.set(part, base);
    }
    // Every line but the last has its "\n"; the last has one only when the
    // text ends in one. i < parts.length - 1 says exactly that.
    ids[i] = (base << 1) | (i < parts.length - 1 ? 0 : 1);
  }
  return { ids, parts, count };
}

/**
 * The cost of a valid (not necessarily shortest) edit script of
 * a[alo..alo+n) into b[blo..blo+m), found by a linear resync greedy: walk
 * both texts together, and at a mismatch delete ahead to, insert ahead to,
 * or replace into the nearest point where the next three lines agree
 * again. Every line is kept, deleted, inserted or replaced and counted, so
 * the cost is a true upper bound on the shortest distance.
 */
function heuristicU(a, alo, n, b, blo, m) {
  const W = 100;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < n && j < m) {
    if (a[alo + i] === b[blo + j]) {
      i++;
      j++;
      continue;
    }
    // The nearest resync by deletion (a[i+p] == b[j], next lines agreeing)
    // and by insertion (a[i] == b[j+q]), each confirmed by 3 lines.
    let bestP = -1;
    for (let p = 1; p <= W && i + p < n; p++) {
      if (a[alo + i + p] === b[blo + j]) {
        let c = 0;
        while (c < 3 && i + p + c < n && j + c < m && a[alo + i + p + c] === b[blo + j + c]) c++;
        if (c >= 3) {
          bestP = p;
          break;
        }
      }
    }
    let bestQ = -1;
    for (let q = 1; q <= W && j + q < m; q++) {
      if (a[alo + i] === b[blo + j + q]) {
        let c = 0;
        while (c < 3 && i + c < n && j + q + c < m && a[alo + i + c] === b[blo + j + q + c]) c++;
        if (c >= 3) {
          bestQ = q;
          break;
        }
      }
    }
    const rep = i + 1 < n && j + 1 < m && a[alo + i + 1] === b[blo + j + 1];
    if (bestP >= 0 && (bestQ < 0 || bestP <= bestQ) && (!rep || bestP <= 2)) {
      i += bestP;
      edits += bestP;
    } else if (bestQ >= 0 && (!rep || bestQ <= 2)) {
      j += bestQ;
      edits += bestQ;
    } else if (rep) {
      i++;
      j++;
      edits += 2;
    } else if (bestP >= 0) {
      i += bestP;
      edits += bestP;
    } else if (bestQ >= 0) {
      j += bestQ;
      edits += bestQ;
    } else {
      // No resync in reach: delete one line and look again.
      i++;
      edits++;
    }
  }
  return edits + (n - i) + (m - j);
}

/**
 * The edit script of a[alo..alo+n) into b[blo..blo+m), as runs of
 * { kind, count } in order, by the header's rule, with the banded search:
 * at depth d only diagonals k with |k - (n - m)| <= U - d are walked, U an
 * upper bound on the distance. Returns null when no path reaches both ends
 * by depth U, which only happens when U was below the true distance.
 */
function editRunsBanded(a, alo, n, b, blo, m, U) {
  const Kf = n - m;
  // Row d at offset d*d, entry k at k + d, -1 for a diagonal no path reached.
  const need = (U + 1) * (U + 1);
  if (vCache === null || vCache.length < need) vCache = new Int32Array(need);
  const V = vCache;

  // Depth 0: the snake from the first lines.
  let x = 0;
  while (x < n && x < m && a[alo + x] === b[blo + x]) x++;
  V[0] = x;
  let D = 0;
  let kF = 0;
  let found = x === n && x === m;
  // The band at depth 0 holds only k = 0.
  let kloPrev = 0;
  let khiPrev = 0;
  for (let d = 1; d <= U && !found; d++) {
    const klo = Math.max(-d, Kf - (U - d));
    const khi = Math.min(d, Kf + (U - d));
    let k = klo;
    if (((k - d) & 1) !== 0) k++;
    const off = d * d;
    const pBase = (d - 1) * (d - 1) + d;
    const oBase = off + d;
    // The deletion's path for the first k: read it once, then carry the
    // insertion's path forward as the next step's deletion's path.
    let xd = k > kloPrev ? V[pBase + k - 2] : -1;
    // Two diagonals per turn, so the two loads overlap; the tail loop
    // handles the last diagonal when the band holds an odd count.
    for (; k + 2 <= khi; k += 4) {
      // Diagonal k. A move past the end of either text is no candidate:
      // a deletion needs an old line left (xd < n), an insertion a new
      // line left (xi - k <= m, its new-lines-consumed count after it).
      {
        const xi = k < khiPrev ? V[pBase + k] : -1;
        const canDel = xd >= 0 && xd < n;
        const canIns = xi >= 0 && xi - k <= m;
        if (!canDel && !canIns) {
          V[oBase + k] = -1;
          xd = xi;
        } else {
          // The candidate further into the old text, the deletion when
          // both reach one point: xd + 1 >= xi.
          let xx = canDel && (!canIns || xd + 1 >= xi) ? xd + 1 : xi;
          let y = xx - k;
          // Follow every run of lines equal in both as far as it goes.
          while (xx < n && y < m && a[alo + xx] === b[blo + y]) {
            xx++;
            y++;
          }
          V[oBase + k] = xx;
          if (xx === n && y === m) {
            D = d;
            kF = k;
            found = true;
            break;
          }
          xd = xi;
        }
      }
      // Diagonal k + 2.
      {
        const k2 = k + 2;
        const xi = k2 < khiPrev ? V[pBase + k2] : -1;
        const canDel = xd >= 0 && xd < n;
        const canIns = xi >= 0 && xi - k2 <= m;
        if (!canDel && !canIns) {
          V[oBase + k2] = -1;
          xd = xi;
        } else {
          let xx = canDel && (!canIns || xd + 1 >= xi) ? xd + 1 : xi;
          let y = xx - k2;
          while (xx < n && y < m && a[alo + xx] === b[blo + y]) {
            xx++;
            y++;
          }
          V[oBase + k2] = xx;
          if (xx === n && y === m) {
            D = d;
            kF = k2;
            found = true;
            break;
          }
          xd = xi;
        }
      }
    }
    if (!found) {
      for (; k <= khi; k += 2) {
        const xi = k < khiPrev ? V[pBase + k] : -1;
        const canDel = xd >= 0 && xd < n;
        const canIns = xi >= 0 && xi - k <= m;
        if (!canDel && !canIns) {
          V[oBase + k] = -1;
          xd = xi;
          continue;
        }
        let xx = canDel && (!canIns || xd + 1 >= xi) ? xd + 1 : xi;
        let y = xx - k;
        while (xx < n && y < m && a[alo + xx] === b[blo + y]) {
          xx++;
          y++;
        }
        V[oBase + k] = xx;
        if (xx === n && y === m) {
          D = d;
          kF = k;
          found = true;
          break;
        }
        xd = xi;
      }
    }
    kloPrev = klo;
    khiPrev = khi;
  }
  if (!found) return null;

  // Walk back down from (D, kF): at each depth the snake that ends the
  // depth (its length read off the two rows, never by re-walking lines,
  // so a repeated line can never pull the walk past the edit move), then
  // the one edit that depth made, chosen by the same rule as the search.
  const kinds = [];
  const counts = [];
  let xx = n;
  let k = kF;
  for (let d = D; d >= 1; d--) {
    const pBase = (d - 1) * (d - 1) + d;
    const kloP = Math.max(-(d - 1), Kf - (U - d + 1));
    const khiP = Math.min(d - 1, Kf + (U - d + 1));
    let pk;
    let isDel;
    if (k === -d) {
      pk = k + 1;
      isDel = false;
    } else if (k === d) {
      pk = k - 1;
      isDel = true;
    } else {
      const xd = k > kloP ? V[pBase + k - 2] : -1;
      const xi = k < khiP ? V[pBase + k] : -1;
      const canDel = xd >= 0 && xd < n;
      const canIns = xi >= 0 && xi - k <= m;
      if (canDel && (!canIns || xd + 1 >= xi)) {
        pk = k - 1;
        isDel = true;
      } else {
        pk = k + 1;
        isDel = false;
      }
    }
    const px = V[pBase + pk - 1];
    if (isDel) {
      // Edit (px, py) -> (px + 1, py), snake (px + 1, py) -> (xx, yy).
      const keep = xx - px - 1;
      if (keep > 0) {
        kinds.push(KEEP);
        counts.push(keep);
      }
      kinds.push(DELETE);
      counts.push(1);
    } else {
      // Edit (px, py) -> (px, py + 1), snake (px, py + 1) -> (xx, yy).
      const keep = xx - px;
      if (keep > 0) {
        kinds.push(KEEP);
        counts.push(keep);
      }
      kinds.push(INSERT);
      counts.push(1);
    }
    xx = px;
    k = pk;
  }
  if (xx > 0) {
    kinds.push(KEEP);
    counts.push(xx);
  }

  // Reverse into order, merging runs of one kind that touch (a zero-length
  // snake between two edits of the same kind leaves them adjacent).
  const runs = [];
  for (let i = kinds.length - 1; i >= 0; i--) {
    const kind = kinds[i];
    const count = counts[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/**
 * The same edit script by the plain unpruned search (the v1 search: every
 * diagonal at every depth, rows grown as needed). Only a safety net, run
 * when the banded search reports the bound was wrong; it always terminates.
 */
function editRunsPlain(a, alo, n, b, blo, m) {
  let cap = 256;
  let V = new Int32Array(cap * cap);
  const ensure = (d) => {
    if (d < cap) return;
    let next = cap * 2;
    while (next <= d) next *= 2;
    const grown = new Int32Array(next * next);
    grown.set(V);
    V = grown;
    cap = next;
  };
  let x = 0;
  while (x < n && x < m && a[alo + x] === b[blo + x]) x++;
  V[0] = x;
  let D = 0;
  let kF = 0;
  if (x !== n || x !== m) {
    outer: for (let d = 1; ; d++) {
      ensure(d);
      const off = d * d;
      const poff = (d - 1) * (d - 1);
      for (let k = -d; k <= d; k += 2) {
        const xd = k > -d ? V[poff + k + d - 2] : -1;
        const xi = k < d ? V[poff + k + d] : -1;
        const canDel = xd >= 0 && xd < n;
        const canIns = xi >= 0 && xi - k <= m;
        if (!canDel && !canIns) {
          V[off + k + d] = -1;
          continue;
        }
        let xx = canDel && (!canIns || xd + 1 >= xi) ? xd + 1 : xi;
        let y = xx - k;
        while (xx < n && y < m && a[alo + xx] === b[blo + y]) {
          xx++;
          y++;
        }
        V[off + k + d] = xx;
        if (xx === n && y === m) {
          D = d;
          kF = k;
          break outer;
        }
      }
    }
  }
  const kinds = [];
  const counts = [];
  let xx = n;
  let k = kF;
  for (let d = D; d >= 1; d--) {
    const poff = (d - 1) * (d - 1);
    let pk;
    let isDel;
    if (k === -d) {
      pk = k + 1;
      isDel = false;
    } else if (k === d) {
      pk = k - 1;
      isDel = true;
    } else {
      const xd = V[poff + k + d - 2];
      const xi = V[poff + k + d];
      const canDel = xd >= 0 && xd < n;
      const canIns = xi >= 0 && xi - k <= m;
      if (canDel && (!canIns || xd + 1 >= xi)) {
        pk = k - 1;
        isDel = true;
      } else {
        pk = k + 1;
        isDel = false;
      }
    }
    const px = V[poff + pk + (d - 1)];
    if (isDel) {
      const keep = xx - px - 1;
      if (keep > 0) {
        kinds.push(KEEP);
        counts.push(keep);
      }
      kinds.push(DELETE);
      counts.push(1);
    } else {
      const keep = xx - px;
      if (keep > 0) {
        kinds.push(KEEP);
        counts.push(keep);
      }
      kinds.push(INSERT);
      counts.push(1);
    }
    xx = px;
    k = pk;
  }
  if (xx > 0) {
    kinds.push(KEEP);
    counts.push(xx);
  }
  const runs = [];
  for (let i = kinds.length - 1; i >= 0; i--) {
    const kind = kinds[i];
    const count = counts[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, parts, i) {
  return i < parts.length - 1 ? `${op}${parts[i]}\n` : `${op}${parts[i]}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const A = tokenize(input.old, intern);
  const B = tokenize(input.new, intern);
  const a = A.ids;
  const b = B.ids;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  // The banded search, with the resync greedy's upper bound; the plain
  // search only if the bound ever proves wrong (it cannot: a valid script
  // never costs less than the shortest one).
  let mid;
  const U = heuristicU(a, prefix, midN, b, prefix, midM);
  if (U <= 12000) mid = editRunsBanded(a, prefix, midN, b, prefix, midM, U);
  if (mid === undefined || mid === null) mid = editRunsPlain(a, prefix, midN, b, prefix, midM);
  runs.push(...mid);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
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
      for (; at < c.o; at++) out.push(written('=', A.parts, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', A.parts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', B.parts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', A.parts, at));
  }
  return out.join('');
}
