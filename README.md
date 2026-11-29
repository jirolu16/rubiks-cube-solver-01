# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jirolu16/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jirolu16/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A fast two-phase Rubik's Cube solver in TypeScript. Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty, $175 in USDC.

## How it works

A two-phase solver (Kociemba's idea) written from scratch:

- **Phase 1** drives the cube into the subgroup G1 (all edges and corners oriented, middle-slice edges in the middle slice), guided by combined pruning tables for (twist, slice) and (flip, slice).
- **Phase 2** finishes inside G1 with quarter turns of U/D and half turns of R/L/F/B, guided by pruning tables for (corner permutation, slice permutation) and (U/D edge permutation, slice permutation).
- All tables are built at run time by breadth-first search from the move definitions, so the repository stays small (no precomputed tables).
- The search is iterative deepening over the total length with fixed node budgets, so it is fully deterministic: no wall clock, no randomness. Two runs write identical bytes.

## Practice score

On the kit's practice set (10 cubes): **653,831** out of 1,000,000, average solution 19.7 moves in the half-turn metric, in about 6.5 seconds. The house baseline (two-phase 1.0.0) scores 564,967.

## Run it

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`). Needs Node 22+. No dependencies, no network.
