// Rubik's Cube solver: two-phase search (Kociemba's idea) over several
// configurations of the same cube (identity, inverse, and the three choices
// of which face pair plays the U/D role), iterating on the total solution
// length with fixed node budgets. Fully deterministic: the search effort is
// bounded by node counts only, never by the wall clock, and every table is
// generated at run time from the move definitions below.
//
// Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR). Node 22+, no deps.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- moves ---
// Faces in Kociemba order U, R, F, D, L, B. A move number is face * 3 +
// power, power 0 = clockwise quarter turn (looking at the face), 1 = half
// turn, 2 = counter-clockwise quarter turn. Corners are numbered URF, UFL,
// ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR,
// FL, BL, BR. A state is (cp, co, ep, eo); multiplying a state by a move m
// gives new_cp[i] = cp[m.cp[i]], new_co[i] = (co[m.cp[i]] + m.co[i]) % 3,
// and the same pattern for edges with % 2.

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function multiplyState(s, m, out) {
  for (let i = 0; i < 8; i++) {
    const f = m.cp[i];
    out.cp[i] = s.cp[f];
    out.co[i] = (s.co[f] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const f = m.ep[i];
    out.ep[i] = s.ep[f];
    out.eo[i] = (s.eo[f] + m.eo[i]) % 2;
  }
  return out;
}

function identityState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// The 18 moves, composed from the six quarter turns.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = identityState();
  for (let power = 0; power < 3; power++) {
    cur = multiplyState(cur, BASIC[face], identityState());
    MOVES.push(cur);
  }
}

const FACE_NAME = 'URFDLB';
const MOVE_NAME = [];
for (let m = 0; m < 18; m++) MOVE_NAME.push(FACE_NAME[(m / 3) | 0] + ['', '2', "'"][m % 3]);
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // opposite face of each face
// The ten moves of phase 2 (the subgroup G1): U, U2, U', D, D2, D', R2, L2, F2, B2.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const IS_G1 = new Array(18).fill(false);
for (const m of G1_MOVES) IS_G1[m] = true;
const FACE_OF = [];
for (let m = 0; m < 18; m++) FACE_OF.push((m / 3) | 0);
// Moves allowed after a move on face pf (lists indexed by pf + 1; index 0
// is the start position, where every move is allowed): never the same face
// twice in a row, and of an opposite-face pair only in increasing face
// order, so every move sequence is generated exactly once.
const MOVES_AFTER = [];
for (let pf = -1; pf < 6; pf++) {
  const list = [];
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF[m];
    if (face === pf) continue;
    if (pf >= 0 && face === OPPOSITE[pf] && face < pf) continue;
    list.push(m);
  }
  MOVES_AFTER.push(list);
}
const G1_AFTER = []; // the same lists as indices into G1_MOVES, for phase 2
for (let pf = -1; pf < 6; pf++) {
  const list = [];
  for (let k = 0; k < 10; k++) {
    const face = FACE_OF[G1_MOVES[k]];
    if (face === pf) continue;
    if (pf >= 0 && face === OPPOSITE[pf] && face < pf) continue;
    list.push(k);
  }
  G1_AFTER.push(list);
}

// ------------------------------------------------------- facelet parsing ---
// Facelet layout of the 54-letter string (faces U, R, F, D, L, B, nine
// stickers each, row by row as seen from outside): which facelets belong to
// each corner and edge position, and the colours of each cubie.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const st = identityState();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = 0;
    while (CORNER_COLOR[j][0] !== c0 || CORNER_COLOR[j][1] !== c1 || CORNER_COLOR[j][2] !== c2) j++;
    st.cp[i] = j;
    st.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = 0, o = 0;
    while (j < 12 && (EDGE_COLOR[j][0] !== a || EDGE_COLOR[j][1] !== b)) j++;
    if (j === 12) {
      j = 0;
      while (EDGE_COLOR[j][0] !== b || EDGE_COLOR[j][1] !== a) j++;
      o = 1;
    }
    st.ep[i] = j;
    st.eo[i] = o;
  }
  return st;
}

function invertState(s) {
  const inv = identityState();
  for (let i = 0; i < 8; i++) {
    inv.cp[s.cp[i]] = i;
    inv.co[s.cp[i]] = (3 - s.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[s.ep[i]] = i;
    inv.eo[s.ep[i]] = s.eo[i];
  }
  return inv;
}

// ------------------------------------------------------------ coordinates ---
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k === 0 ? 1 : n === 0 ? 0 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function twistCoord(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipCoord(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
// Colex rank of the set of positions holding the four slice edges (8..11).
function sliceCoord(ep) {
  let rank = 0, seen = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { seen++; rank += BINOM[i][seen]; }
  }
  return rank;
}
const SLICE_GOAL = BINOM[8][1] + BINOM[9][2] + BINOM[10][3] + BINOM[11][4]; // positions {8,9,10,11} = 494
function sliceUnrank(rank) {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let j = 4; j >= 1; j--) {
    let p = j - 1;
    while (BINOM[p + 1][j] <= r) p++;
    pos[j - 1] = p;
    r -= BINOM[p][j];
  }
  return pos;
}
function permCoord(p, n) {
  let c = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    c += cnt * FACT[n - 1 - i];
  }
  return c;
}
function permUnrank(c, n, out) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  let r = c;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (r / f) | 0;
    r -= k * f;
    out[i] = rest[k];
    rest.splice(k, 1);
  }
  return out;
}
function cornerPermCoord(cp) { return permCoord(cp, 8); }
function edgePermCoord(ep) { return permCoord(ep.slice(0, 8), 8); }
function slicePermCoord(ep) {
  return permCoord([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
}

// ------------------------------------------------------------- move tables ---
// Built once at start-up by applying the moves to representative states.
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cornerMoveP2 = new Uint16Array(40320 * 10);
const edgeMoveP2 = new Uint16Array(40320 * 10);
const slicePermMove = new Uint8Array(24 * 10);

function buildMoveTables() {
  const tmp = identityState();
  const rep = identityState();
  // twist: only the corner orientations matter; cp stays the identity.
  for (let t = 0; t < 2187; t++) {
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { rep.co[i] = x % 3; sum += rep.co[i]; x = (x / 3) | 0; }
    rep.co[7] = (3 - (sum % 3)) % 3;
    for (let i = 0; i < 8; i++) rep.cp[i] = i;
    for (let m = 0; m < 18; m++) {
      multiplyState(rep, MOVES[m], tmp);
      twistMove[t * 18 + m] = twistCoord(tmp.co);
    }
  }
  // flip: only the edge orientations matter; ep stays the identity.
  for (let f = 0; f < 2048; f++) {
    let sum = 0;
    for (let i = 0; i < 11; i++) { rep.eo[i] = (f >> (10 - i)) & 1; sum += rep.eo[i]; }
    rep.eo[11] = sum % 2;
    for (let i = 0; i < 12; i++) rep.ep[i] = i;
    for (let m = 0; m < 18; m++) {
      multiplyState(rep, MOVES[m], tmp);
      flipMove[f * 18 + m] = flipCoord(tmp.eo);
    }
  }
  // slice: only which positions hold slice edges matters.
  for (let s = 0; s < 495; s++) {
    const pos = sliceUnrank(s);
    const isSlice = new Array(12).fill(false);
    for (const p of pos) isSlice[p] = true;
    for (let i = 0; i < 12; i++) rep.ep[i] = isSlice[i] ? 8 : 0;
    for (let m = 0; m < 18; m++) {
      const ep2 = new Array(12);
      for (let i = 0; i < 12; i++) ep2[i] = isSlice[MOVES[m].ep[i]] ? 8 : 0;
      sliceMove[s * 18 + m] = sliceCoord(ep2);
    }
  }
  // Phase-2 tables, over the ten G1 moves only.
  const p8 = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, p8);
    for (let i = 0; i < 8; i++) { rep.cp[i] = p8[i]; rep.co[i] = 0; }
    for (let k = 0; k < 10; k++) {
      multiplyState(rep, MOVES[G1_MOVES[k]], tmp);
      cornerMoveP2[c * 10 + k] = cornerPermCoord(tmp.cp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    permUnrank(e, 8, p8);
    for (let i = 0; i < 8; i++) rep.ep[i] = p8[i];
    for (let i = 8; i < 12; i++) rep.ep[i] = i;
    for (let k = 0; k < 10; k++) {
      multiplyState(rep, MOVES[G1_MOVES[k]], tmp);
      edgeMoveP2[e * 10 + k] = edgePermCoord(tmp.ep);
    }
  }
  const p4 = new Array(4);
  for (let sp = 0; sp < 24; sp++) {
    permUnrank(sp, 4, p4);
    for (let i = 0; i < 8; i++) rep.ep[i] = i;
    for (let i = 0; i < 4; i++) rep.ep[8 + i] = p4[i] + 8;
    for (let k = 0; k < 10; k++) {
      multiplyState(rep, MOVES[G1_MOVES[k]], tmp);
      slicePermMove[sp * 10 + k] = slicePermCoord(tmp.ep);
    }
  }
}

// ---------------------------------------------------------- pruning tables ---
function bfsPrune(size, startIdx, neighbours) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    neighbours(cur, (nxt) => {
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    });
  }
  return dist;
}

let pruneTS, pruneFS, pruneCS, pruneES, pruneTF;
function buildPruneTables() {
  pruneTS = bfsPrune(2187 * 495, SLICE_GOAL, (cur, emit) => {
    const t = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(twistMove[t * 18 + m] * 495 + sliceMove[s * 18 + m]);
  });
  pruneFS = bfsPrune(2048 * 495, SLICE_GOAL, (cur, emit) => {
    const f = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(flipMove[f * 18 + m] * 495 + sliceMove[s * 18 + m]);
  });
  pruneCS = bfsPrune(40320 * 24, 0, (cur, emit) => {
    const c = (cur / 24) | 0, sp = cur % 24;
    for (let k = 0; k < 10; k++) emit(cornerMoveP2[c * 10 + k] * 24 + slicePermMove[sp * 10 + k]);
  });
  pruneES = bfsPrune(40320 * 24, 0, (cur, emit) => {
    const e = (cur / 24) | 0, sp = cur % 24;
    for (let k = 0; k < 10; k++) emit(edgeMoveP2[e * 10 + k] * 24 + slicePermMove[sp * 10 + k]);
  });
  // (twist, flip) distances, ignoring the slice: a third phase-1 bound that
  // catches interactions the two slice tables miss. Inline BFS, as this
  // table is the largest of the phase-1 tables (2187 x 2048 states).
  {
    const size = 2187 * 2048;
    const dist = new Uint8Array(size).fill(255);
    const queue = new Int32Array(size);
    let head = 0, tail = 0;
    dist[0] = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const t = (cur / 2048) | 0, f = cur % 2048;
      const d = dist[cur] + 1;
      const tb = t * 18, fb = f * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = twistMove[tb + m] * 2048 + flipMove[fb + m];
        if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
      }
    }
    pruneTF = dist;
  }
}

// ----------------------------------------------------------------- search ---
// All search effort is counted in nodes on a shared counter and bounded by
// fixed caps, so runs are byte-for-byte deterministic.
const SEARCH = { nodes: 0, limit: 0, aborted: false };
let p2Abort = false; // set when a single phase-2 call exhausts its own cap
let p2Deadline = 0; // SEARCH.nodes value at which the current phase-2 call stops
let P2_CALL_CAP = 300000;
const STATS = { leaves: 0, p2calls: 0 };

const path1 = new Int8Array(16);
const path2 = new Int8Array(40);
let sol2Len = 0;

// Bounded depth-first search inside G1 for a completion of length <= limit.
// prevFace is the face of the move before this search (or -1), so the first
// move cannot merge with it.
function dfs2(corn, edge, sperm, depth, limit, prevFace) {
  if (p2Abort || SEARCH.aborted) return false;
  ++SEARCH.nodes;
  if ((SEARCH.nodes & 1023) === 0) { // budget checks are batched; overshoot is bounded and harmless
    if (SEARCH.nodes > SEARCH.limit) { SEARCH.aborted = true; return false; }
    if (SEARCH.nodes > p2Deadline) { p2Abort = true; return false; }
  }
  if (corn === 0 && edge === 0 && sperm === 0) { sol2Len = depth; return true; }
  const rem = limit - depth;
  if (rem === 0) return false;
  const h = Math.max(pruneCS[corn * 24 + sperm], pruneES[edge * 24 + sperm]);
  if (h > rem) return false;
  const list = G1_AFTER[prevFace + 1];
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    path2[depth] = G1_MOVES[k];
    if (dfs2(cornerMoveP2[corn * 10 + k], edgeMoveP2[edge * 10 + k], slicePermMove[sperm * 10 + k], depth + 1, limit, FACE_OF[G1_MOVES[k]])) return true;
    if (p2Abort || SEARCH.aborted) return false;
  }
  return false;
}

const leafState = identityState();
const leafTmp = identityState();
// Replay the phase-1 path in path1[0..d1) on the real cubies and read off
// the phase-2 coordinates of the state it reaches.
function leafCoords(state, d1) {
  leafState.cp = state.cp.slice(); leafState.co = state.co.slice();
  leafState.ep = state.ep.slice(); leafState.eo = state.eo.slice();
  for (let i = 0; i < d1; i++) {
    multiplyState(leafState, MOVES[path1[i]], leafTmp);
    leafState.cp = leafTmp.cp.slice(); leafState.co = leafTmp.co.slice();
    leafState.ep = leafTmp.ep.slice(); leafState.eo = leafTmp.eo.slice();
  }
  return {
    corn: cornerPermCoord(leafState.cp),
    edge: edgePermCoord(leafState.ep),
    sperm: slicePermCoord(leafState.ep),
  };
}

// Called at a phase-1 leaf (a G1 state at exactly depth d1): try to finish
// the cube from there within ctx.L2 moves of phase 2.
function tryPhase2(ctx, d1) {
  STATS.leaves++;
  if (d1 > 0 && ctx.skipG1Tail && IS_G1[path1[d1 - 1]]) return false;
  const { corn, edge, sperm } = leafCoords(ctx.state, d1);
  const prevFace = d1 > 0 ? ((path1[d1 - 1] / 3) | 0) : -1;
  p2Abort = false;
  p2Deadline = SEARCH.nodes + P2_CALL_CAP;
  STATS.p2calls++;
  const ok = dfs2(corn, edge, sperm, 0, ctx.L2, prevFace);
  if (ok) {
    const out = [];
    for (let i = 0; i < d1; i++) out.push(path1[i]);
    for (let i = 0; i < sol2Len; i++) out.push(path2[i]);
    ctx.result = out;
    return true;
  }
  return false;
}

// Phase-1 depth-first search to a G1 state at exactly depth d1, tracking
// only the three phase-1 coordinates.
function dfs1(tw, fl, sl, depth, d1, prevFace, ctx) {
  if (SEARCH.aborted) return false;
  ++SEARCH.nodes;
  if ((SEARCH.nodes & 1023) === 0 && SEARCH.nodes > SEARCH.limit) { SEARCH.aborted = true; return false; }
  const rem = d1 - depth;
  const h = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl], pruneTF[tw * 2048 + fl]);
  if (h > rem) return false;
  if (rem === 0) return tryPhase2(ctx, depth); // h == 0 here, so this is a G1 state
  const list = MOVES_AFTER[prevFace + 1];
  const twB = tw * 18, flB = fl * 18, slB = sl * 18;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    path1[depth] = m;
    if (dfs1(twistMove[twB + m], flipMove[flB + m], sliceMove[slB + m], depth + 1, d1, FACE_OF[m], ctx)) return true;
    if (SEARCH.aborted) return false;
  }
  return false;
}

// Collecting variant of the phase-1 search: at each G1 leaf, record the
// leaf's phase-2 coordinates and lower bound instead of searching at once,
// so the caller can try the most promising leaves first. Collection stops
// at ctx.deadline nodes (ctx.stop), independently of the global budget.
function dfs1Collect(tw, fl, sl, depth, d1, prevFace, ctx) {
  if (ctx.stop || SEARCH.aborted) return;
  ++SEARCH.nodes;
  if ((SEARCH.nodes & 1023) === 0) { // budget checks are batched; overshoot is bounded and harmless
    if (SEARCH.nodes > SEARCH.limit) { SEARCH.aborted = true; return; }
    if (SEARCH.nodes > ctx.deadline) { ctx.stop = true; return; }
  }
  const rem = d1 - depth;
  const h = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl], pruneTF[tw * 2048 + fl]);
  if (h > rem) return;
  if (rem === 0) {
    if (d1 > 0 && IS_G1[path1[d1 - 1]]) return;
    const { corn, edge, sperm } = leafCoords(ctx.state, d1);
    const h2 = Math.max(pruneCS[corn * 24 + sperm], pruneES[edge * 24 + sperm]);
    if (!ctx.collectAll && h2 > ctx.L2) return;
    const key = (corn * 40320 + edge) * 24 + sperm;
    if (ctx.seen.has(key)) return;
    ctx.seen.add(key);
    ctx.cand.push({ corn, edge, sperm, h2, slack: ctx.L2 - h2, d1, path: Array.from(path1.subarray(0, d1)) });
    return;
  }
  const list = MOVES_AFTER[prevFace + 1];
  const twB = tw * 18, flB = fl * 18, slB = sl * 18;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    path1[depth] = m;
    dfs1Collect(twistMove[twB + m], flipMove[flB + m], sliceMove[slB + m], depth + 1, d1, FACE_OF[m], ctx);
    if (ctx.stop || SEARCH.aborted) return;
  }
}

// Search one fixed phase-1 depth d1 with phase 2 interleaved at the leaves
// (used for depth 13, where collecting the whole leaf pool is too costly:
// the interleaved search spends its nodes only along paths whose leaves can
// still finish within L). Phase-2 calls get a small cap, since completions
// this deep are short.
function solveDepth(state, d1, L, nodeLimit) {
  SEARCH.nodes = 0; SEARCH.limit = nodeLimit; SEARCH.aborted = false;
  const tw = twistCoord(state.co), fl = flipCoord(state.eo), sl = sliceCoord(state.ep);
  const ctx = { state, L2: L - d1, skipG1Tail: true, result: null };
  const savedCap = P2_CALL_CAP;
  P2_CALL_CAP = 30000;
  dfs1(tw, fl, sl, 0, d1, -1, ctx);
  P2_CALL_CAP = savedCap;
  solveDepth.lastNodes = SEARCH.nodes;
  return ctx.result;
}
solveDepth.lastNodes = 0;

const COLLECT_PER_D1 = 40000000;
// Find a solution of total length at most L, or null. For each phase-1
// depth, the reachable G1 leaves are collected (bounded per depth) and
// tried in order of decreasing phase-2 slack (phase-2 limit minus phase-2
// lower bound): the leaves most likely to finish come first.
function solveForLimit(state, L, nodeLimit) {
  SEARCH.nodes = 0; SEARCH.limit = nodeLimit; SEARCH.aborted = false;
  const tw = twistCoord(state.co), fl = flipCoord(state.eo), sl = sliceCoord(state.ep);
  const lb1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  const seen = new Set();
  const d1Max = Math.min(12, L);
  for (let d1 = lb1; d1 <= d1Max && !SEARCH.aborted; d1++) {
    const cand = [];
    const ctx = {
      state, L2: L - d1, cand, seen, stop: false,
      deadline: Math.min(SEARCH.limit, SEARCH.nodes + COLLECT_PER_D1),
    };
    dfs1Collect(tw, fl, sl, 0, d1, -1, ctx);
    cand.sort((a, b) => (b.slack - a.slack) || (a.d1 - b.d1));
    for (const leaf of cand) {
      if (SEARCH.aborted) break;
      const prevFace = leaf.d1 > 0 ? ((leaf.path[leaf.d1 - 1] / 3) | 0) : -1;
      p2Abort = false;
      p2Deadline = SEARCH.nodes + P2_CALL_CAP;
      STATS.p2calls++;
      if (dfs2(leaf.corn, leaf.edge, leaf.sperm, 0, L - leaf.d1, prevFace)) {
        const out = leaf.path.slice();
        for (let i = 0; i < sol2Len; i++) out.push(path2[i]);
        solveForLimit.lastNodes = SEARCH.nodes;
        return out;
      }
    }
  }
  solveForLimit.lastNodes = SEARCH.nodes;
  return null;
}

// Classic first-solution search: phase 1 of increasing depth, each G1 leaf
// finished with a generous phase-2 allowance. Used to secure some solution
// before the length iteration starts.
function solveGreedy(state, nodeLimit) {
  SEARCH.nodes = 0; SEARCH.limit = nodeLimit; SEARCH.aborted = false;
  const tw = twistCoord(state.co), fl = flipCoord(state.eo), sl = sliceCoord(state.ep);
  const lb1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  const ctx = { state, L2: 16, result: null, skipG1Tail: false };
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (dfs1(tw, fl, sl, 0, d1, -1, ctx)) { solveGreedy.lastNodes = SEARCH.nodes; return ctx.result; }
    if (SEARCH.aborted) break;
  }
  solveGreedy.lastNodes = SEARCH.nodes;
  return null;
}

// ------------------------------------------------------------ configurations ---
// The same cube is searched in up to six configurations: as given, inverted,
// and reoriented so another face pair plays the U/D role (the F/B axis, then
// the R/L axis), each also inverted. A reorientation is a whole-cube
// rotation of the facelet string followed by renaming the colours so the
// centres are standard again; a solution found in that frame maps back by
// renaming its face letters the other way.

const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceOfNormal(n) {
  if (n[1] === 1) return 0;
  if (n[1] === -1) return 3;
  if (n[0] === 1) return 1;
  if (n[0] === -1) return 4;
  if (n[2] === 1) return 2;
  return 5;
}
// Geometry of the 54 facelets: position (on the cubie grid) and outward
// normal, following the net in the competition's cube definition.
const GEOM = [];
{
  for (let idx = 0; idx < 54; idx++) {
    const face = (idx / 9) | 0, r = ((idx % 9) / 3) | 0, c = idx % 3;
    let pos;
    switch (face) {
      case 0: pos = [c - 1, 1, r - 1]; break;        // U: rows run B -> F
      case 1: pos = [1, 1 - r, 1 - c]; break;        // R: rows U -> D, cols F -> B
      case 2: pos = [c - 1, 1 - r, 1]; break;        // F: rows U -> D, cols L -> R
      case 3: pos = [c - 1, -1, 1 - r]; break;       // D: rows run F -> B
      case 4: pos = [-1, 1 - r, c - 1]; break;       // L: rows U -> D, cols B -> F
      default: pos = [1 - c, 1 - r, -1]; break;      // B: rows U -> D, cols R -> L
    }
    GEOM.push([pos, FACE_NORMAL[face]]);
  }
}
const GEOM_KEY = new Map();
for (let idx = 0; idx < 54; idx++) {
  const [p, n] = GEOM[idx];
  GEOM_KEY.set(((p[0] + 1) + 3 * (p[1] + 1) + 9 * (p[2] + 1)) * 6 + faceOfNormal(n), idx);
}
function geomKey(p, n) {
  return ((p[0] + 1) + 3 * (p[1] + 1) + 9 * (p[2] + 1)) * 6 + faceOfNormal(n);
}

// Build, for a whole-cube rotation rot([x,y,z]) -> [x',y',z']: the facelet
// permutation of the rotated string, the new-face -> old-face map used to
// translate solution moves back, and the colour rename that makes the
// rotated string's centres standard again.
function buildRotation(rot) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const [p, n] = GEOM[i];
    perm[GEOM_KEY.get(geomKey(rot(p), rot(n)))] = i;
  }
  const faceMap = new Array(6); // faceMap[newFace] = oldFace now at that side
  for (let of = 0; of < 6; of++) faceMap[faceOfNormal(rot(FACE_NORMAL[of]))] = of;
  const rename = new Array(6); // rename[oldFace] = newFace its centre moves to
  for (let nf = 0; nf < 6; nf++) rename[faceMap[nf]] = nf;
  return { perm, faceMap, rename };
}
const ROTATIONS = [
  buildRotation(([x, y, z]) => [x, -z, y]), // F/B axis becomes the U/D axis
  buildRotation(([x, y, z]) => [-y, x, z]), // R/L axis becomes the U/D axis
];

function rotateString(s, rot) {
  const out = new Array(54);
  for (let j = 0; j < 54; j++) out[j] = FACE_NAME[rot.rename[FACE_NAME.indexOf(s[rot.perm[j]])]];
  return out.join('');
}

const INV_POWER = [2, 1, 0];
function invertMoveSeq(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(((moves[i] / 3) | 0) * 3 + INV_POWER[moves[i] % 3]);
  return out;
}

function buildConfigs(faceStr, state) {
  const cfgs = [];
  cfgs.push({ state, map: (mv) => mv });
  cfgs.push({ state: invertState(state), map: invertMoveSeq });
  for (const rot of ROTATIONS) {
    const rState = fromFacelets(rotateString(faceStr, rot));
    const fm = rot.faceMap;
    const rotMap = (mv) => mv.map((m) => fm[(m / 3) | 0] * 3 + (m % 3));
    cfgs.push({ state: rState, map: rotMap });
    cfgs.push({ state: invertState(rState), map: (mv) => rotMap(invertMoveSeq(mv)) });
  }
  return cfgs;
}

// ------------------------------------------------------------------ driver ---
const GREEDY_CAP = 6000000;
let ATTEMPT_CAP = 8000000;
// Absolute per-cube safety bound on total search nodes. A softer per-cube
// allocation (computed in main from a global budget) gates the expensive
// steps, so that one stubborn cube cannot starve the others; the pooled
// attempts in descend() run against this hard bound instead, so a solution
// found by a step that crosses the soft allocation is still usable.
const HARD_BUDGET = 150000000;
let lastSpent = 0;

// Collect a configuration's G1 leaves into cfg.pool, phase-1 depths up to
// d1Max (cfg.collectedTo remembers how far it already went). Each leaf
// records its phase-2 coordinates, phase-2 lower bound and phase-1 path.
// The pool is independent of the target length, so every length attempt
// reuses it.
function collectMore(cfg, d1Max, nodeBudget) {
  SEARCH.nodes = 0; SEARCH.limit = nodeBudget; SEARCH.aborted = false;
  const state = cfg.state;
  const tw = twistCoord(state.co), fl = flipCoord(state.eo), sl = sliceCoord(state.ep);
  const lb1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  if (!cfg.pool) { cfg.pool = []; cfg.seen = new Set(); cfg.collectedTo = lb1 - 1; }
  for (let d1 = Math.max(lb1, cfg.collectedTo + 1); d1 <= d1Max && !SEARCH.aborted; d1++) {
    const ctx = {
      state, L2: 99, cand: cfg.pool, seen: cfg.seen, stop: false, collectAll: true,
      deadline: Math.min(SEARCH.limit, SEARCH.nodes + COLLECT_PER_D1),
    };
    dfs1Collect(tw, fl, sl, 0, d1, -1, ctx);
    if (!ctx.stop && !SEARCH.aborted) cfg.collectedTo = d1;
  }
  collectMore.lastNodes = SEARCH.nodes;
}

// Try to finish from the pooled leaves at total length at most L: leaves
// whose own lower bound (phase-1 depth + phase-2 bound) exceeds L are
// skipped, the rest are tried in order of decreasing slack.
function tryLeaves(cand, L, nodeLimit) {
  SEARCH.nodes = 0; SEARCH.limit = nodeLimit; SEARCH.aborted = false;
  const usable = cand.filter((leaf) => leaf.d1 + leaf.h2 <= L);
  usable.sort((a, b) => ((L - b.d1 - b.h2) - (L - a.d1 - a.h2)) || (a.d1 - b.d1));
  for (const leaf of usable) {
    if (SEARCH.aborted) break;
    const prevFace = leaf.d1 > 0 ? ((leaf.path[leaf.d1 - 1] / 3) | 0) : -1;
    p2Abort = false;
    p2Deadline = SEARCH.nodes + P2_CALL_CAP;
    if (dfs2(leaf.corn, leaf.edge, leaf.sperm, 0, L - leaf.d1, prevFace)) {
      const out = leaf.path.slice();
      for (let i = 0; i < sol2Len; i++) out.push(path2[i]);
      tryLeaves.lastNodes = SEARCH.nodes;
      return out;
    }
  }
  tryLeaves.lastNodes = SEARCH.nodes;
  return null;
}

function solveCube(faceStr, cubeBudget) {
  const state = fromFacelets(faceStr);
  const configs = buildConfigs(faceStr, state);
  let lb = 0;
  for (const cfg of configs) {
    const tw = twistCoord(cfg.state.co), fl = flipCoord(cfg.state.eo), sl = sliceCoord(cfg.state.ep);
    lb = Math.max(lb, pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  }
  let spent = 0;
  let best = null;
  const dbg = () => {};
  for (const cfg of configs) {
    const sol = solveGreedy(cfg.state, GREEDY_CAP);
    spent += solveGreedy.lastNodes;
    dbg('greedy len', sol ? sol.length : null, 'nodes', solveGreedy.lastNodes);
    if (sol) { best = cfg.map(sol); break; }
  }
  if (!best) { // very defensive: a plain length-capped search per configuration
    for (const cfg of configs) {
      const sol = solveForLimit(cfg.state, 26, ATTEMPT_CAP * 2);
      spent += solveForLimit.lastNodes;
      if (sol) { best = cfg.map(sol); break; }
    }
  }
  if (!best) { lastSpent = spent; return []; }
  // Length iteration over pooled leaves, configuration by configuration:
  // collect the shallow leaves (phase-1 depth at most 11) and try to beat
  // the incumbent down; if the cube is still long, collect depth 12 too
  // and try again, before moving on to the next configuration.
  const floor = Math.max(lb, 14);
  const descend = (cfg) => {
    let L = best.length - 1;
    while (L >= floor && best.length > 15 && spent < HARD_BUDGET) {
      const sol = tryLeaves(cfg.pool, L, ATTEMPT_CAP);
      spent += tryLeaves.lastNodes;
      dbg('L', L, 'found', sol ? sol.length : null, 'nodes', tryLeaves.lastNodes, 'spent', spent);
      if (!sol) break;
      best = cfg.map(sol);
      L = best.length - 1;
    }
  };
  for (let ci = 0; ci < configs.length; ci++) {
    const cfg = configs[ci];
    if (best.length <= 15 || spent >= cubeBudget) break;
    if (best.length <= 17 && spent >= 20000000) break; // good length, already invested a lot
    collectMore(cfg, 11, 8000000);
    spent += collectMore.lastNodes;
    dbg('cfg', ci, 'pool<=11', cfg.pool.length, 'collect nodes', collectMore.lastNodes, 'spent', spent);
    descend(cfg);
    if (best.length <= 16 || spent >= cubeBudget) break;
    collectMore(cfg, 12, 30000000);
    spent += collectMore.lastNodes;
    dbg('cfg', ci, 'pool<=12', cfg.pool.length, 'collect nodes', collectMore.lastNodes, 'spent', spent);
    descend(cfg);
  }
  // Phase C: cubes that are still long may need a 13-move phase 1, which
  // the pooled search above never reaches (phase-1 depth is capped at 12
  // there). Collect the depth-13 leaves of each configuration into its
  // pool (bounded per configuration) and retry the pooled attempts.
  // Configurations are tried in order of their pooled lower bound (the
  // smallest phase-1 depth + phase-2 bound over the depth-<=12 pool):
  // empirically the winning decomposition usually sits in a configuration
  // whose bound is lowest.
  if (best.length >= 18) {
    const order = configs.map((cfg, ci) => {
      let minLB = 99;
      if (cfg.pool) for (const leaf of cfg.pool) if (leaf.d1 + leaf.h2 < minLB) minLB = leaf.d1 + leaf.h2;
      return { cfg, ci, minLB };
    }).sort((a, b) => (a.minLB - b.minLB) || (a.ci - b.ci));
    let deepSpent = 0;
    for (const { cfg, ci } of order) {
      if (best.length <= 17 || deepSpent >= 50000000 || spent >= cubeBudget) break;
      collectMore(cfg, 13, 16000000);
      deepSpent += collectMore.lastNodes;
      spent += collectMore.lastNodes;
      dbg('cfg', ci, 'pool<=13', cfg.pool.length, 'collect nodes', collectMore.lastNodes, 'spent', spent);
      descend(cfg);
    }
  }
  lastSpent = spent;
  return best;
}

function main() {
  buildMoveTables();
  buildPruneTables();
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const ids = readdirSync(inDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^i\d{3}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  // Global search budget over all cubes (in nodes, so the two grading
  // runs are identical): each cube is guaranteed a reserve, and whatever
  // remains is handed out in order, so a run of stubborn cubes early on
  // cannot leave nothing for the later ones.
  const GLOBAL_BUDGET = 580000000;
  const RESERVE = 40000000;
  let globalSpent = 0;
  for (let idx = 0; idx < ids.length; idx++) {
    const id = ids[idx];
    const reserve = (ids.length - idx - 1) * RESERVE;
    const soft = Math.max(RESERVE, Math.min(115000000, GLOBAL_BUDGET - globalSpent - reserve));
    const faceStr = readFileSync(join(inDir, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(faceStr, soft);
    globalSpent += lastSpent;
    mkdirSync(join(outDir, id), { recursive: true });
    writeFileSync(join(outDir, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

main();
