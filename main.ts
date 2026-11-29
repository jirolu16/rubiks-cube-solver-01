// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// A two-phase solver (Kociemba's idea) written from scratch in TypeScript:
// phase 1 drives the cube into the subgroup G1 (all edges and corners
// oriented, middle-slice edges in the middle slice) using combined
// pruning tables built at run time; phase 2 finishes inside G1 with
// quarter turns of U/D and half turns of R/L/F/B. The search is an
// iterative-deepening DFS with fixed node budgets, so it is fully
// deterministic: no wall clock, no randomness, no environment input
// beyond the input/output directories. Two runs write identical bytes.
//
// Usage (as the harness runs it): node /bot/main.ts
//   reads  /input/<id>/cube.txt  (or $MAKEFUN_INPUT_DIR)
//   writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
// Local practice run:
//   MAKEFUN_INPUT_DIR=kit/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
//
// A cube is (cp, co, ep, eo): corner permutation/orientation and edge
// permutation/orientation. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB
// are 0..7; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR are 0..11.
// The six face turns below are the competition's own move definitions
// (generator/subject/cube.mjs in the kit): a move m sends the piece at
// position m.cp[to] to position `to`, twisting it by m.co[to].
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six basic quarter turns, faces U R F D L B in that order.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// All 18 moves: move number m = face * 3 + power, power 0 quarter turn,
// 1 half turn, 2 counter-quarter turn. MOVE[m] is the composed cubie move.
const MOVE_CP: number[][] = [];
const MOVE_CO: number[][] = [];
const MOVE_EP: number[][] = [];
const MOVE_EO: number[][] = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    const b = BASIC[f];
    const ncp = new Array(8);
    const nco = new Array(8);
    const nep = new Array(12);
    const neo = new Array(12);
    for (let to = 0; to < 8; to++) {
      ncp[to] = cp[b.cp[to]];
      nco[to] = (co[b.cp[to]] + b.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      nep[to] = ep[b.ep[to]];
      neo[to] = (eo[b.ep[to]] + b.eo[to]) % 2;
    }
    cp = ncp; co = nco; ep = nep; eo = neo;
    MOVE_CP.push(cp.slice());
    MOVE_CO.push(co.slice());
    MOVE_EP.push(ep.slice());
    MOVE_EO.push(eo.slice());
  }
}

// Move names, in the same order as the move numbers.
const MOVE_NAME: string[] = [];
for (let f = 0; f < 6; f++) {
  for (const s of ['', '2', "'"]) MOVE_NAME.push(FACES[f] + s);
}

// Facelet tables for parsing a 54-letter cube string (Kociemba order:
// faces U, R, F, D, L, B, nine facelets each, row by row as seen from
// outside with U up). CORNER_FACELET[i] lists the three facelet indices
// of corner i, EDGE_FACELET[i] the two of edge i.
const F = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCube(): Cube {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c: Cube): Cube {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply move number m to cube c, in place, with the kit's semantics.
function applyMove(c: Cube, m: number): void {
  const mcp = MOVE_CP[m];
  const mco = MOVE_CO[m];
  const mep = MOVE_EP[m];
  const meo = MOVE_EO[m];
  const cp = c.cp;
  const co = c.co;
  const ep = c.ep;
  const eo = c.eo;
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    ncp[to] = cp[mcp[to]];
    nco[to] = (co[mcp[to]] + mco[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    nep[to] = ep[mep[to]];
    neo[to] = (eo[mep[to]] + meo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

function isSolved(c: Cube): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Parse a 54-letter facelet string into cubie form, or null if invalid.
function fromFacelets(s: string): Cube | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates
//
// Phase 1 uses twist (corner orientation, 3^7 = 2187), flip (edge
// orientation, 2^11 = 2048) and slice (which four edge slots hold the
// middle-slice edges FR, FL, BL, BR, C(12,4) = 495). Phase 2 uses the
// corner permutation (8! = 40320), the permutation of the eight U/D edges
// (8! = 40320) and the permutation of the four slice edges (4! = 24).
// Every move table below is derived at run time from the six basic moves
// above, by decoding a coordinate, applying a move and re-encoding.
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_EP = 40320;
const N_SP = 24;

// Binomial coefficients C(n, k) for n <= 12, k <= 4.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1]);
  for (let k = 1; k <= 4; k++) {
    CNK[n][k] = n < k ? 0 : n === k ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

function twistEncode(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function twistDecode(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

function flipEncode(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = (f << 1) | eo[i];
  return f;
}

function flipDecode(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum % 2;
}

// Rank of the four set-bit positions p0 < p1 < p2 < p3 (combinadic),
// flipped so the solved arrangement (slice edges at positions 8..11)
// is 0, the value the pruning search and phase 1 target.
function sliceEncodeFromPositions(p: number[]): number {
  return 494 - (CNK[p[0]][1] + CNK[p[1]][2] + CNK[p[2]][3] + CNK[p[3]][4]);
}

function sliceDecode(s: number, p: number[]): void {
  let r = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let c = k - 1;
    while (CNK[c + 1][k] <= r) c++;
    p[k - 1] = c;
    r -= CNK[c][k];
  }
}

function sliceOf(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return sliceEncodeFromPositions(p);
}

// Lehmer code of a permutation of 0..n-1.
function permEncode(perm: number[]): number {
  const n = perm.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}

function permDecode(idx: number, n: number, perm: number[]): void {
  const rem: number[] = [];
  for (let i = 0; i < n; i++) rem.push(i);
  for (let i = 0; i < n; i++) {
    const f = factorial(n - 1 - i);
    const c = (idx / f) | 0;
    idx %= f;
    perm[i] = rem[c];
    rem.splice(c, 1);
  }
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function factorial(n: number): number {
  return FACT[n];
}

function twistOf(c: Cube): number {
  return twistEncode(c.co);
}

function flipOf(c: Cube): number {
  return flipEncode(c.eo);
}

function cornerPermOf(c: Cube): number {
  return permEncode(c.cp);
}

function edgePermUDOf(c: Cube): number {
  return permEncode(c.ep.slice(0, 8));
}

function slicePermOf(c: Cube): number {
  const sp = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return permEncode(sp);
}

// Phase 2 moves: quarter turns of U and D, half turns of R, L, F, B.
// These keep the U/D edges on U/D and the slice edges in the slice.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const N_P2 = P2.length;

// Move tables, built once at start-up.
let TWIST_MOVE: Int16Array = new Int16Array(0);
let FLIP_MOVE: Int16Array = new Int16Array(0);
let SLICE_MOVE: Int16Array = new Int16Array(0);
let CORNER_MOVE2: Int32Array = new Int32Array(0);
let EDGE_MOVE2: Int32Array = new Int32Array(0);
let SPERM_MOVE: Uint8Array = new Uint8Array(0);

function buildMoveTables(): void {
  // Twist.
  TWIST_MOVE = new Int16Array(N_TWIST * 18);
  {
    const co = new Array(8);
    const nco = new Array(8);
    for (let t = 0; t < N_TWIST; t++) {
      twistDecode(t, co);
      for (let m = 0; m < 18; m++) {
        const mcp = MOVE_CP[m];
        const mco = MOVE_CO[m];
        for (let to = 0; to < 8; to++) nco[to] = (co[mcp[to]] + mco[to]) % 3;
        TWIST_MOVE[t * 18 + m] = twistEncode(nco);
      }
    }
  }
  // Flip.
  FLIP_MOVE = new Int16Array(N_FLIP * 18);
  {
    const eo = new Array(12);
    const neo = new Array(12);
    for (let f = 0; f < N_FLIP; f++) {
      flipDecode(f, eo);
      for (let m = 0; m < 18; m++) {
        const mep = MOVE_EP[m];
        const meo = MOVE_EO[m];
        for (let to = 0; to < 12; to++) neo[to] = (eo[mep[to]] + meo[to]) % 2;
        FLIP_MOVE[f * 18 + m] = flipEncode(neo);
      }
    }
  }
  // Slice (positions of the four slice edges).
  SLICE_MOVE = new Int16Array(N_SLICE * 18);
  {
    const p = new Array(4);
    const mask = new Array(12);
    const nmask = new Array(12);
    const np = new Array(4);
    for (let s = 0; s < N_SLICE; s++) {
      sliceDecode(s, p);
      for (let i = 0; i < 12; i++) mask[i] = 0;
      for (let k = 0; k < 4; k++) mask[p[k]] = 1;
      for (let m = 0; m < 18; m++) {
        const mep = MOVE_EP[m];
        for (let to = 0; to < 12; to++) nmask[to] = mask[mep[to]];
        let n = 0;
        for (let to = 0; to < 12; to++) if (nmask[to]) np[n++] = to;
        SLICE_MOVE[s * 18 + m] = sliceEncodeFromPositions(np);
      }
    }
  }
  // Corner permutation under phase-2 moves.
  CORNER_MOVE2 = new Int32Array(N_CP * N_P2);
  {
    const cp = new Array(8);
    const ncp = new Array(8);
    for (let c = 0; c < N_CP; c++) {
      permDecode(c, 8, cp);
      for (let mi = 0; mi < N_P2; mi++) {
        const mcp = MOVE_CP[P2[mi]];
        for (let to = 0; to < 8; to++) ncp[to] = cp[mcp[to]];
        CORNER_MOVE2[c * N_P2 + mi] = permEncode(ncp);
      }
    }
  }
  // U/D edge permutation under phase-2 moves.
  EDGE_MOVE2 = new Int32Array(N_EP * N_P2);
  {
    const ep = new Array(8);
    const nep = new Array(8);
    for (let e = 0; e < N_EP; e++) {
      permDecode(e, 8, ep);
      for (let mi = 0; mi < N_P2; mi++) {
        const mep = MOVE_EP[P2[mi]];
        for (let to = 0; to < 8; to++) nep[to] = ep[mep[to]];
        EDGE_MOVE2[e * N_P2 + mi] = permEncode(nep);
      }
    }
  }
  // Slice-edge permutation under phase-2 moves.
  SPERM_MOVE = new Uint8Array(N_SP * N_P2);
  {
    const sp = new Array(4);
    const nsp = new Array(4);
    for (let s = 0; s < N_SP; s++) {
      permDecode(s, 4, sp);
      for (let mi = 0; mi < N_P2; mi++) {
        const mep = MOVE_EP[P2[mi]];
        for (let to = 0; to < 4; to++) nsp[to] = sp[mep[to + 8] - 8];
        SPERM_MOVE[s * N_P2 + mi] = permEncode(nsp);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables
//
// Each table gives the exact distance from a pair of coordinates to the
// solved pair, found by breadth-first search over the moves. Phase 1
// reads max(twistSlice, flipSlice) as its heuristic; phase 2 reads
// max(cornerSlice, edgeSlice). All four tables are built once at start-up
// from the move tables above; the build is deterministic.
// ---------------------------------------------------------------------------

let TWIST_SLICE: Int8Array = new Int8Array(0);
let FLIP_SLICE: Int8Array = new Int8Array(0);
let CORNER_SLICE: Int8Array = new Int8Array(0);
let EDGE_SLICE: Int8Array = new Int8Array(0);

type MoveTable = Int16Array | Int32Array | Uint8Array;

function buildPruning(
  nA: number,
  nB: number,
  moveA: MoveTable,
  moveB: MoveTable,
  nMoves: number,
): Int8Array {
  const size = nA * nB;
  const table = new Int8Array(size);
  table.fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const idx = queue[head++];
      const a = (idx / nB) | 0;
      const b = idx - a * nB;
      const baseA = a * nMoves;
      const baseB = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const idx2 = moveA[baseA + m] * nB + moveB[baseB + m];
        if (table[idx2] === -1) {
          table[idx2] = depth;
          queue[tail++] = idx2;
        }
      }
    }
  }
  return table;
}

function buildPruningTables(): void {
  TWIST_SLICE = buildPruning(N_TWIST, N_SLICE, TWIST_MOVE, SLICE_MOVE, 18);
  FLIP_SLICE = buildPruning(N_FLIP, N_SLICE, FLIP_MOVE, SLICE_MOVE, 18);
  CORNER_SLICE = buildPruning(N_CP, N_SP, CORNER_MOVE2, SPERM_MOVE, N_P2);
  EDGE_SLICE = buildPruning(N_EP, N_SP, EDGE_MOVE2, SPERM_MOVE, N_P2);
}

// ---------------------------------------------------------------------------
// Search
//
// Iterative deepening over the total length. Phase 1 is a depth-first
// search over all 18 moves down to G1, pruned by max(twistSlice,
// flipSlice) and by never repeating a face or undoing an opposite face
// out of order. At every G1 state it reaches, phase 2 runs an
// iterative-deepening search over the 10 G1 moves, pruned by
// max(cornerSlice, edgeSlice). Effort is bounded by node counts only,
// never by the clock, so the result is deterministic.
//
// A single phase-2 attempt is also capped (per-call node cap): a G1
// state whose phase-2 search would run long is abandoned in favour of
// the next G1 state phase 1 finds.
// ---------------------------------------------------------------------------

let nodesLeft = 0;
let nodesFloor = 0;
let p1Seq: number[] = [];
let p2Seq: number[] = [];
let p2Found: number[] | null = null;
let found: number[] | null = null;

// Nodes one phase-2 attempt may spend before its G1 state is abandoned.
const P2_CALL_CAP = 50000;

function opposite(face: number): number {
  return face < 3 ? face + 3 : face - 3;
}

function p2dfs(
  cp: number,
  ep: number,
  sp: number,
  depth: number,
  lim: number,
  prevFace: number,
): boolean {
  if (nodesLeft <= nodesFloor) return false;
  nodesLeft--;
  const h = Math.max(CORNER_SLICE[cp * N_SP + sp], EDGE_SLICE[ep * N_SP + sp]);
  if (h === 0) {
    p2Found = p2Seq.slice(0, depth);
    return true;
  }
  if (depth + h > lim) return false;
  for (let mi = 0; mi < N_P2; mi++) {
    const m = P2[mi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === opposite(prevFace) && face < prevFace) continue;
    const ncp = CORNER_MOVE2[cp * N_P2 + mi];
    const nep = EDGE_MOVE2[ep * N_P2 + mi];
    const nsp = SPERM_MOVE[sp * N_P2 + mi];
    p2Seq[depth] = mi;
    if (p2dfs(ncp, nep, nsp, depth + 1, lim, face)) return true;
    if (nodesLeft <= nodesFloor) return false;
  }
  return false;
}

// Try to finish the cube from a G1 state reached after `depth` phase-1
// moves (the moves are in p1Seq), with total length at most maxTotal.
function tryPhase2(start: Cube, depth: number, maxTotal: number): boolean {
  const c = cloneCube(start);
  for (let i = 0; i < depth; i++) applyMove(c, p1Seq[i]);
  const cp = cornerPermOf(c);
  const ep = edgePermUDOf(c);
  const sp = slicePermOf(c);
  const lim = maxTotal - depth;
  const h2 = Math.max(CORNER_SLICE[cp * N_SP + sp], EDGE_SLICE[ep * N_SP + sp]);
  if (h2 > lim) return false;
  const savedFloor = nodesFloor;
  nodesFloor = Math.max(nodesFloor, nodesLeft - P2_CALL_CAP);
  for (let d2 = h2; d2 <= lim; d2++) {
    p2Found = null;
    if (p2dfs(cp, ep, sp, 0, d2, -1)) {
      found = p1Seq.slice(0, depth);
      for (const mi of p2Found) found.push(P2[mi]);
      nodesFloor = savedFloor;
      return true;
    }
    if (nodesLeft <= nodesFloor) break;
  }
  nodesFloor = savedFloor;
  return false;
}

function p1dfs(
  twist: number,
  flip: number,
  slice: number,
  depth: number,
  d1: number,
  maxTotal: number,
  prevFace: number,
  start: Cube,
): boolean {
  if (nodesLeft <= nodesFloor) return false;
  nodesLeft--;
  if (depth === d1) {
    // Reached exactly the phase-1 depth this pass is enumerating: a G1
    // state here gets a phase-2 attempt with the whole remaining length.
    // (G1 states at a smaller depth were already tried by an earlier pass.)
    if (twist === 0 && flip === 0 && slice === 0) {
      return tryPhase2(start, depth, maxTotal);
    }
    return false;
  }
  const h = Math.max(
    TWIST_SLICE[twist * N_SLICE + slice],
    FLIP_SLICE[flip * N_SLICE + slice],
  );
  if (depth + h > d1) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === opposite(prevFace) && face < prevFace) continue;
    const ntw = TWIST_MOVE[twist * 18 + m];
    const nfl = FLIP_MOVE[flip * 18 + m];
    const nsl = SLICE_MOVE[slice * 18 + m];
    p1Seq[depth] = m;
    if (p1dfs(ntw, nfl, nsl, depth + 1, d1, maxTotal, face, start)) return true;
    if (nodesLeft <= nodesFloor) return false;
  }
  return false;
}

// Search for a solution of total length at most maxTotal, spending at
// most `cap` nodes of the shared budget. Returns the move numbers or null.
function searchMaxTotal(start: Cube, maxTotal: number, cap: number): number[] | null {
  const savedFloor = nodesFloor;
  nodesFloor = Math.max(nodesFloor, nodesLeft - cap);
  found = null;
  const twist = twistOf(start);
  const flip = flipOf(start);
  const slice = sliceOf(start.ep);
  const d1max = Math.min(12, maxTotal);
  const h1 = Math.max(
    TWIST_SLICE[twist * N_SLICE + slice],
    FLIP_SLICE[flip * N_SLICE + slice],
  );
  // Smallest phase-1 depth first: those G1 states keep the most length
  // for phase 2, so phase 2 usually succeeds on the first states tried.
  for (let d1 = h1; d1 <= d1max; d1++) {
    if (p1dfs(twist, flip, slice, 0, d1, maxTotal, -1, start)) break;
    if (nodesLeft <= nodesFloor) break;
  }
  const result = found;
  nodesFloor = savedFloor;
  return result;
}

// Solve one cube. First secure a solution, then try shorter totals while
// the node budget lasts. Never returns null for a valid cube.
function solveOne(start: Cube, budget: number): number[] | null {
  if (isSolved(start)) return [];
  nodesLeft = budget;
  nodesFloor = 0;
  p1Seq = new Array(30);
  p2Seq = new Array(30);
  // Most of the budget goes to the first pass: some cubes need millions
  // of phase-1 nodes before the G1 state that admits a short phase 2.
  let best: number[] | null = searchMaxTotal(start, 22, Math.floor(budget * 0.75));
  if (!best) best = searchMaxTotal(start, 24, Math.floor(budget * 0.125));
  if (!best) best = searchMaxTotal(start, 28, Math.floor(budget * 0.125));
  if (!best) best = searchMaxTotal(start, 30, nodesLeft);
  if (!best) return null;
  for (const t of [21, 20, 19, 18]) {
    if (nodesLeft <= 0) break;
    const cap = Math.min(10000000, Math.floor(nodesLeft / 2));
    const r = searchMaxTotal(start, t, cap);
    if (r) best = r;
    else break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

// Node budget per cube. The whole run is bounded by node counts, never
// by the clock, so two executions write identical bytes.
const NODE_BUDGET_PER_CUBE = 30000000;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  buildMoveTables();
  buildPruningTables();
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let moves: number[] = [];
    if (cube) {
      const sol = solveOne(cube, NODE_BUDGET_PER_CUBE);
      if (sol) moves = sol;
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(
      join(OUTPUT_DIR, id, 'solution.txt'),
      moves.map((m) => MOVE_NAME[m]).join(' ') + '\n',
    );
  }
}

main();
