# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lycann666/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lycann666/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

Entry for the [make.fun bounty "Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program that solves 10 scrambled 3x3x3 cubes as shortly as it can in the half-turn metric.

## How it works

`main.ts` (Node 22, no dependencies, no network) implements Kociemba's
two-phase algorithm from scratch:

- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` with
  IDA* over exact pruning tables: corner-twist x slice, edge-flip x slice,
  and twist x flip.
- **Phase 2** finishes inside the subgroup with IDA* over corner-permutation
  x slice-perm and U/D-edge-perm x slice-perm tables.
- All tables are built at startup by breadth-first search from the solved state.
- The search is driven by a **fixed node budget, never the wall clock**, so two
  runs on the same set write byte-identical output.
- Each cube is solved **twice — forwards and from its inverse** (the inverse
  search walks a different tree, so the best of the two is shorter than one
  deeper search for the same budget) and the shorter verified solution wins.
  Every solution is replayed on the cube before it is written.

## Running it

```sh
# the harness way (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
node main.ts

# locally on the practice set
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Local results (practice set, `grade-local`)

- **Score 702,992** (house baseline two-phase 1.0.0: ~564,967) — **10/10 solved**,
  average **19.1 moves**, deterministic (two runs byte-identical), ~15 s for the set.
- Two fresh 10-cube sets drawn from the kit generator (stress test, not the
  practice set): **730,366** and **697,995**, 10/10 solved on each.

## License

MIT — see [LICENSE](LICENSE).
