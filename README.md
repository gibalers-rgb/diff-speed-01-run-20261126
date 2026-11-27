# diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/gibalers-rgb/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/gibalers-rgb/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, make.fun's own line diff: `solve.js`
returns exactly its `makefun-diff/1` patch for every input, and `main.ts`
(the house driver) answers every case in `/input/cases.json` with it.

## How it is faster

The house baseline runs Myers's greedy search with one linked-list path
object per diagonal per depth, allocating as it goes, and compares lines as
strings. This entry keeps the exact same search and the exact same
deletion-wins tie-break, but:

- lines are interned to small integer ids through one `Map` shared by both
  texts (equal lines get equal ids; a line's id also records whether it
  ends its text with a newline, so `"foo\n"` and a bare last line `"foo"`
  never collide), so every comparison in the search is one integer compare;
- the search keeps its furthest-reaching old-lines-consumed count per
  diagonal in one flat `Int32Array` (row `d` at offset `d*d`), with no
  allocation at all inside the search;
- the script is recovered by walking those rows back down, re-applying the
  same tie-break at every step, and reading each snake's length off the two
  rows instead of re-walking lines, which reproduces the baseline's path
  exactly — including on the generator's ambiguous cases (repeated runs
  grown or shrunk, moved blocks, CRLF lines, texts ending with no newline).

No dependencies, no network, no caching between cases. MIT licensed.

## Layout

- `solve.js` — the entry: `run(input)` returns makefun-diff 1.0.0's patch.
- `main.ts` — the program the harness runs (`node /bot/main.ts`).
- `LICENSE` — MIT.
