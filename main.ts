// Rubik's Cube solver — Kociemba two-phase, written from scratch in this session.
//
// One program answers 10 scrambled cubes (facelet strings, Kociemba order U,R,F,D,L,B)
// with short move strings in the half-turn metric. Method: phase 1 drives the cube into
// the subgroup <U,D,R2,F2,L2,B2> (all corners oriented, all edges oriented, the four
// middle-slice edges back in the middle slice), phase 2 finishes inside that subgroup.
// Both phases are IDA* over exact pruning tables built at startup by breadth-first
// search from the solved state. The search is driven by a fixed NODE budget, never by
// the wall clock, so two runs on the same set write byte-identical output.
//
// Coordinates (all standard Kociemba coordinates, derived here from the cubie model):
//   phase 1: corner twist (3^7 = 2187), edge flip (2^11 = 2048),
//            middle-slice placement (C(12,4) * 4! = 11880)
//   phase 2: corner permutation (8! = 40320), permutation of the 8 U/D edges (40320),
//            permutation of the 4 slice edges (4! = 24)
// Pruning tables: flip x slice, twist x slice, twist x flip, corner-perm x slice-perm,
// U/D-edge-perm x slice-perm.
//
// Pure JavaScript (no TypeScript-only syntax), Node built-ins only, no network,
// no clock, no environment reads except the input/output directory overrides the
// harness itself documents (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR).
// MIT License — see LICENSE.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);
// Phase-2 moves (move numbers): U U2 U' R2 F2 D D2 D' L2 B2
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// ---------------------------------------------------------------- cubie model
// The six face turns, as the kit's cube definition fixes them: for each face, the
// permutation of the 8 corners / 12 edges and the orientation deltas it applies.
// cp[to] = corner that moves INTO position `to`; co[to] added (mod 3) at `to`.
// Same convention for ep / eo (mod 2). A quarter turn applies a face once, a half
// turn twice, a counter-quarter three times.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A cube state: cp/co (8 corners), ep/eo (12 edges). Corner ids: 0 URF, 1 UFL,
// 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB. Edge ids: 0 UR, 1 UF, 2 UL, 3 UB,
// 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR (8..11 are the middle slice).
class St {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  reset() {
    for (let i = 0; i < 8; i++) { this.cp[i] = i; this.co[i] = 0; }
    for (let i = 0; i < 12; i++) { this.ep[i] = i; this.eo[i] = 0; }
    return this;
  }
  copy(o) {
    for (let i = 0; i < 8; i++) { this.cp[i] = o.cp[i]; this.co[i] = o.co[i]; }
    for (let i = 0; i < 12; i++) { this.ep[i] = o.ep[i]; this.eo[i] = o.eo[i]; }
    return this;
  }
  // Apply one quarter turn of face f (0..5), in place.
  quarter(f) {
    const B = BASIC[f];
    const ncp = new Array(8); const nco = new Array(8);
    for (let to = 0; to < 8; to++) { const from = B.cp[to]; ncp[to] = this.cp[from]; nco[to] = (this.co[from] + B.co[to]) % 3; }
    const nep = new Array(12); const neo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = B.ep[to]; nep[to] = this.ep[from]; neo[to] = (this.eo[from] + B.eo[to]) % 2; }
    this.cp = ncp; this.co = nco; this.ep = nep; this.eo = neo;
    return this;
  }
  // Apply move number m (face*3 + power; power 0 = 90deg, 1 = 180deg, 2 = 270deg).
  move(m) {
    const f = (m / 3) | 0;
    const n = (m % 3) + 1;
    for (let k = 0; k < n; k++) this.quarter(f);
    return this;
  }
  solved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// ---------------------------------------------------------------- facelets
// Facelet indices (0-based) of each cubie, Kociemba order U,R,F,D,L,B, 9 per face.
// Corner facelets are listed U/D face first, then the other two in clockwise order.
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
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = new St();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const b = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === a && cc[2] === b);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    st.cp[i] = j;
    st.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    st.ep[i] = j;
    st.eo[i] = o;
  }
  return st;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CNK[n].push(0);
    else if (k === 0 || k === n) CNK[n].push(1);
    else CNK[n].push(CNK[n - 1][k - 1] + CNK[n - 1][k]);
  }
}
// Lehmer code of a permutation of 0..n-1 (array `a`, length n).
function lehmer(a, n) {
  let idx = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let v = 0; v < a[i]; v++) if (!used[v]) c++;
    used[a[i]] = true;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function unlehmer(idx, n, out) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = rem.splice(d, 1)[0];
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_SLICE_COMB = 495;
const N_CP = 40320, N_EPUD = 40320, N_SP = 24;

function twistOf(co) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; }
function setTwist(st, v) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { st.co[i] = v % 3; v = (v / 3) | 0; sum += st.co[i]; }
  st.co[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; }
function setFlip(st, v) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { st.eo[i] = v % 2; v = (v / 2) | 0; sum += st.eo[i]; }
  st.eo[11] = (2 - (sum % 2)) % 2;
}
// Slice coordinate: which 4 of the 12 edge positions hold slice edges (8..11),
// as a combination rank, times 24 plus the Lehmer code of those 4 edges in
// position order. Index = comb * 24 + perm, 0..11879. Slice "position" alone
// (phase-1 coordinate) is (index / 24) | 0, 0..494.
function sliceOf(ep) {
  let comb = 0, x = 0;
  const edges = [];
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { comb += CNK[i][x + 1]; edges.push(ep[i] - 8); x++; }
  }
  return comb * 24 + lehmer(edges, 4);
}
function setSlice(st, idx) {
  let comb = (idx / 24) | 0;
  const perm = idx % 24;
  const pos = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (CNK[p + 1] && CNK[p + 1][j + 1] <= comb) p++;
    // largest p with C(p, j+1) <= comb
    while (CNK[p][j + 1] > comb) p--;
    pos[j] = p;
    comb -= CNK[p][j + 1];
  }
  const e = unlehmer(perm, 4, [0, 0, 0, 0]);
  const inSlice = new Array(12).fill(false);
  for (let j = 0; j < 4; j++) { st.ep[pos[j]] = e[j] + 8; inSlice[pos[j]] = true; }
  let nxt = 0;
  for (let i = 0; i < 12; i++) if (!inSlice[i]) st.ep[i] = nxt++;
}
function cpOf(cp) { return lehmer(cp, 8); }
function setCp(st, idx) { unlehmer(idx, 8, st.cp); }
// Permutation of the 8 U/D edges (ids 0..7) over positions 0..7.
function epudOf(ep) { return lehmer(ep.slice(0, 8), 8); }
function setEpud(st, idx) {
  unlehmer(idx, 8, st.ep);
  for (let i = 8; i < 12; i++) st.ep[i] = i;
}
// Permutation of the 4 slice edges over positions 8..11.
function spOf(ep) { return lehmer(ep.slice(8, 12).map((e) => e - 8), 4); }
function setSp(st, idx) {
  for (let i = 0; i < 8; i++) st.ep[i] = i;
  const e = unlehmer(idx, 4, [0, 0, 0, 0]);
  for (let j = 0; j < 4; j++) st.ep[8 + j] = e[j] + 8;
}

// ---------------------------------------------------------------- move tables
// moveX[coord * 18 + m]: the coordinate after applying move m. Built by putting
// a coordinate's state into flat arrays (everything else identity) and turning
// it, with no object allocation in the loops. The orientation of a corner/edge
// after a move depends only on the orientation array and the move (positions),
// never on which cubie sits where, so these coordinate transitions are exact.
const T = { ready: false };

// One quarter turn of face f on a permutation array: out[to] = arr[perm[to]].
function permQuarter(arr, perm, out) {
  for (let to = 0; to < arr.length; to++) out[to] = arr[perm[to]];
}
// One quarter turn on a corner-orientation array (values mod 3).
function coQuarter(co, B, out) {
  for (let to = 0; to < 8; to++) out[to] = (co[B.cp[to]] + B.co[to]) % 3;
}
// One quarter turn on an edge-orientation array (values mod 2).
function eoQuarter(eo, B, out) {
  for (let to = 0; to < 12; to++) out[to] = (eo[B.ep[to]] + B.eo[to]) % 2;
}
function twistOfArr(co) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; }
function flipOfArr(eo) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; }

function buildMoveTables() {
  const a8 = new Array(8), b8 = new Array(8);
  const a12 = new Array(12), b12 = new Array(12);
  // twist (2187 x 18)
  T.twist = new Int32Array(N_TWIST * 18);
  for (let i = 0; i < N_TWIST; i++) {
    let v = i, sum = 0;
    for (let j = 6; j >= 0; j--) { a8[j] = v % 3; v = (v / 3) | 0; sum += a8[j]; }
    a8[7] = (3 - (sum % 3)) % 3;
    let cur = a8, nxt = b8;
    for (let f = 0; f < 6; f++) {
      const B = BASIC[f];
      for (let k = 0; k < 3; k++) {
        coQuarter(cur, B, nxt);
        T.twist[i * 18 + f * 3 + k] = twistOfArr(nxt);
        const t = cur; cur = nxt; nxt = t;
      }
      coQuarter(cur, B, nxt); // fourth turn restores the starting state
      const t = cur; cur = nxt; nxt = t;
    }
  }
  // flip (2048 x 18)
  T.flip = new Int32Array(N_FLIP * 18);
  for (let i = 0; i < N_FLIP; i++) {
    let v = i, sum = 0;
    for (let j = 10; j >= 0; j--) { a12[j] = v % 2; v = (v / 2) | 0; sum += a12[j]; }
    a12[11] = (2 - (sum % 2)) % 2;
    let cur = a12, nxt = b12;
    for (let f = 0; f < 6; f++) {
      const B = BASIC[f];
      for (let k = 0; k < 3; k++) {
        eoQuarter(cur, B, nxt);
        T.flip[i * 18 + f * 3 + k] = flipOfArr(nxt);
        const t = cur; cur = nxt; nxt = t;
      }
      eoQuarter(cur, B, nxt);
      const t = cur; cur = nxt; nxt = t;
    }
  }
  // slice (11880 x 18): full FRtoBR coordinate; setSlice decodes it into ep.
  T.slice = new Int32Array(N_SLICE * 18);
  {
    const st = new St();
    for (let i = 0; i < N_SLICE; i++) {
      st.reset(); setSlice(st, i);
      for (let f = 0; f < 6; f++) {
        for (let k = 0; k < 3; k++) { st.quarter(f); T.slice[i * 18 + f * 3 + k] = sliceOf(st.ep); }
        st.quarter(f);
      }
    }
  }
  // phase-2 corner permutation (40320 x 10, MOVES2 order)
  T.cp = new Int32Array(N_CP * 10);
  for (let i = 0; i < N_CP; i++) {
    unlehmer(i, 8, a8);
    for (let k = 0; k < 10; k++) {
      const m = MOVES2[k];
      const B = BASIC[(m / 3) | 0];
      const n = (m % 3) + 1;
      const s1 = new Array(8), s2 = new Array(8);
      for (let j = 0; j < 8; j++) s1[j] = a8[j];
      let c = s1, nx = s2;
      for (let q = 0; q < n; q++) { permQuarter(c, B.cp, nx); const t = c; c = nx; nx = t; }
      T.cp[i * 10 + k] = lehmer(c, 8);
    }
  }
  // phase-2 U/D edge permutation (40320 x 10)
  T.epud = new Int32Array(N_EPUD * 10);
  for (let i = 0; i < N_EPUD; i++) {
    unlehmer(i, 8, a12);
    for (let j = 8; j < 12; j++) a12[j] = j;
    for (let k = 0; k < 10; k++) {
      const m = MOVES2[k];
      const B = BASIC[(m / 3) | 0];
      const n = (m % 3) + 1;
      const s1 = new Array(12), s2 = new Array(12);
      for (let j = 0; j < 12; j++) s1[j] = a12[j];
      let c = s1, nx = s2;
      for (let q = 0; q < n; q++) { permQuarter(c, B.ep, nx); const t = c; c = nx; nx = t; }
      T.epud[i * 10 + k] = lehmer(c.slice(0, 8), 8);
    }
  }
  // phase-2 slice-edge permutation (24 x 10)
  T.sp = new Int32Array(N_SP * 10);
  for (let i = 0; i < N_SP; i++) {
    const e = unlehmer(i, 4, [0, 0, 0, 0]);
    for (let j = 0; j < 8; j++) a12[j] = j;
    for (let j = 0; j < 4; j++) a12[8 + j] = e[j] + 8;
    for (let k = 0; k < 10; k++) {
      const m = MOVES2[k];
      const B = BASIC[(m / 3) | 0];
      const n = (m % 3) + 1;
      const s1 = new Array(12), s2 = new Array(12);
      for (let j = 0; j < 12; j++) s1[j] = a12[j];
      let c = s1, nx = s2;
      for (let q = 0; q < n; q++) { permQuarter(c, B.ep, nx); const t = c; c = nx; nx = t; }
      T.sp[i * 10 + k] = lehmer(c.slice(8, 12).map((x) => x - 8), 4);
    }
  }
}

// Breadth-first distances from index `start` over `nMoves` moves; `trans(i, k)`
// is the index reached from i by move k. Returns a Uint8Array of exact depths.
// (For the phase-1 tables the solved state is not index 0 — the home slice
// positions {8,9,10,11} rank 494 in the combination numbering — so the BFS
// starts at the solved combined index instead of 0.)
function buildPrune(size, nMoves, trans, start = 0) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[start] = 0;
  queue[0] = start;
  let head = 0, tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < nMoves; k++) {
      const j = trans(i, k);
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  buildMoveTables();
  // Phase 1: flip x slice-comb, twist x slice-comb. Combined index = coord * 495 + comb.
  // Solved combined index is 494 (flip/twist 0, home slice-comb 494).
  T.pFlipSlice = buildPrune(N_FLIP * N_SLICE_COMB, 18, (i, m) => {
    const flip = (i / N_SLICE_COMB) | 0;
    const comb = i % N_SLICE_COMB;
    return T.flip[flip * 18 + m] * N_SLICE_COMB + ((T.slice[comb * 24 * 18 + m] / 24) | 0);
  }, 494);
  T.pTwistSlice = buildPrune(N_TWIST * N_SLICE_COMB, 18, (i, m) => {
    const twist = (i / N_SLICE_COMB) | 0;
    const comb = i % N_SLICE_COMB;
    return T.twist[twist * 18 + m] * N_SLICE_COMB + ((T.slice[comb * 24 * 18 + m] / 24) | 0);
  }, 494);
  // Phase 1, third table: twist x flip (2187 x 2048, solved index 0). It prunes
  // branches where twist and flip together still need many moves, which the
  // slice tables alone cannot see.
  T.pTwistFlip = buildPrune(N_TWIST * N_FLIP, 18, (i, m) => {
    const twist = (i / N_FLIP) | 0;
    const flip = i % N_FLIP;
    return T.twist[twist * 18 + m] * N_FLIP + T.flip[flip * 18 + m];
  }, 0);
  // Phase 2: corner-perm x slice-perm, U/D-edge-perm x slice-perm. Index = perm * 24 + sp.
  // MOVES2 index k (0..9) maps to move number MOVES2[k]; trans uses k directly.
  T.pCpSp = buildPrune(N_CP * N_SP, 10, (i, k) => {
    const cp = (i / N_SP) | 0;
    const sp = i % N_SP;
    return T.cp[cp * 10 + k] * N_SP + T.sp[sp * 10 + k];
  });
  T.pEpSp = buildPrune(N_EPUD * N_SP, 10, (i, k) => {
    const ep = (i / N_SP) | 0;
    const sp = i % N_SP;
    return T.epud[ep * 10 + k] * N_SP + T.sp[sp * 10 + k];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
// Moves allowed after a move of face `last` (6 = none yet): any face except the
// same one, and except the opposite face when it would come second (U then D is
// allowed, D then U is not; same for R/L and F/B). Face numbers: 0 U, 1 R, 2 F,
// 3 D, 4 L, 5 B; opposite of f is f+3 for f<3.
function nextMoves(last, phase2) {
  const out = [];
  if (phase2) {
    for (let k = 0; k < 10; k++) {
      const f = (MOVES2[k] / 3) | 0;
      if (last !== 6 && (f === last || f === last - 3)) continue;
      out.push(k);
    }
  } else {
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (last !== 6 && (f === last || f === last - 3)) continue;
      out.push(m);
    }
  }
  return out;
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) { NEXT1.push(nextMoves(last, false)); NEXT2.push(nextMoves(last, true)); }
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Solve one cube. `nodeBudget` counts search nodes (phase-1 + phase-2 steps);
// `maxLen` caps the solution length. Returns the move-number array, or null.
// Deterministic: the budget, not the clock, decides when to stop.
// With `first` set, stop at the first solution found (calibration / fallback).
function solveCube(start, nodeBudget, maxLen, first = false, rev = false) {
  initTables();
  // Reversed move order (a different DFS order, hence different phase-1
  // endpoints) when rev is set.
  const N1 = rev ? NEXT1.map((a) => Array.from(a).reverse()) : NEXT1;
  const N2 = rev ? NEXT2.map((a) => Array.from(a).reverse()) : NEXT2;
  const flip0 = flipOf(start.eo);
  const twist0 = twistOf(start.co);
  const sliceFull0 = sliceOf(start.ep);
  const slice0 = (sliceFull0 / 24) | 0;
  const cp0 = cpOf(start.cp);
  const epud0 = epudOf(start.ep);
  const sp0 = spOf(start.ep);

  const dist1 = (flip, twist, slice) =>
    Math.max(T.pFlipSlice[flip * N_SLICE_COMB + slice], T.pTwistSlice[twist * N_SLICE_COMB + slice], T.pTwistFlip[twist * N_FLIP + flip]);
  const dist2 = (cp, ep, sp) =>
    Math.max(T.pCpSp[cp * N_SP + sp], T.pEpSp[ep * N_SP + sp]);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;
  const dbg = { p1sols: 0, p2calls: 0, p2wins: 0, bestD1: -1, bestD2: -1 };

  function phase2(depth, togo, cp, ep, sp, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (dist2(cp, ep, sp) > togo) return false;
    const next = N2[last];
    for (let k = 0; k < next.length; k++) {
      const kk = next[k];
      const m = MOVES2[kk];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.cp[cp * 10 + kk], T.epud[ep * 10 + kk], T.sp[sp * 10 + kk], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Replay the first d1 path moves on a fresh copy of the start cube and run
  // phase 2 from there, trying d2 = d2min, d2min+1, ... while the total stays
  // under the best length found so far.
  function startPhase2(d1) {
    dbg.p1sols++;
    const st = new St().copy(start);
    for (let i = 0; i < d1; i++) st.move(path[i]);
    const cp = cpOf(st.cp);
    const ep = epudOf(st.ep);
    const sp = spOf(st.ep);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      dbg.p2calls++;
      if (phase2(d1, d2, cp, ep, sp, last)) {
        dbg.p2wins++;
        dbg.bestD1 = d1; dbg.bestD2 = d2;
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      // In the subgroup: only start phase 2 when the last phase-1 move is not
      // itself a subgroup move (else the split point could move earlier).
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = N1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.slice[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = dist1(flip0, twist0, slice0); d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent, dbg };
}

// Verify a move list really solves the cube (independent replay).
function verifySolution(start, moves) {
  const st = new St().copy(start);
  for (const m of moves) st.move(m);
  return st.solved();
}

// ---------------------------------------------------------------- driver
// The inverse cube: if S solves C, then the reversed, move-inverted S solves
// C^-1, and vice versa — but the two-phase search walks a different tree on
// C^-1, so solving both and keeping the shorter answer is strictly better
// than one deeper search for the same node budget (returns flatten fast).
function inverseSt(st) {
  const inv = new St();
  for (let i = 0; i < 8; i++) { inv.cp[st.cp[i]] = i; inv.co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[st.ep[i]] = i; inv.eo[st.ep[i]] = st.eo[i]; }
  return inv;
}
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const f = (m / 3) | 0, p = m % 3;
    return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
  });
}

const NODE_BUDGET = 8000000;    // search nodes per run (forward and inverse)
const MAX_LEN = 22;             // first-pass length cap
const RESCUE_BUDGET = 20000000; // second pass for a cube neither run solved
const RESCUE_LEN = 24;

function solveOne(start) {
  let best = null;
  const take = (moves) => {
    if (moves !== null && verifySolution(start, moves) && (best === null || moves.length < best.length)) best = moves;
  };
  take(solveCube(start, NODE_BUDGET, MAX_LEN).moves);
  const inv = inverseSt(start);
  const rInv = solveCube(inv, NODE_BUDGET, MAX_LEN);
  if (rInv.moves !== null) take(invertMoves(rInv.moves));
  if (best !== null) return best;
  // Rescue: a longer, deeper search for anything the first passes missed.
  take(solveCube(start, RESCUE_BUDGET, RESCUE_LEN).moves);
  const rInv2 = solveCube(inv, RESCUE_BUDGET, RESCUE_LEN);
  if (rInv2.moves !== null) take(invertMoves(rInv2.moves));
  return best ?? [];
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveOne(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();

export { St, fromFacelets, solveCube, verifySolution, initTables, MOVE_NAMES, sliceOf, setSlice, twistOf, flipOf, cpOf, epudOf, spOf, T, N_SLICE_COMB, N_SP, inverseSt, invertMoves };
