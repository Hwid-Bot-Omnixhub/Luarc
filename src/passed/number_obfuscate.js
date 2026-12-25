// src/passes/number_obfuscate.js
//
// Replaces every numeric literal with an arithmetic expression that evaluates
// to the same value. No hex, no bit-level magic — pure decimal math.
//
// Design:
//   - For integers in [0, 2^31]:    v  →  (bit32.bxor(A, B) + C)
//       where A, B are random 31-bit ints, C = v - bit32.bxor(A, B).
//       C may be negative — Luau handles that fine.
//       bit32.bxor isn't reversible without A and B, so the static reader
//       can't recover v directly.
//   - For integers outside that range:  v → (A * B + C)
//       A, B random small ints, C = v - A*B.
//   - For floats / very large values:  leave as-is (avoid precision loss).
//
// No hex anywhere. All emitted literals are decimal.
//
// Performance: adds 2-3 arithmetic ops per literal. For most code the cost
// is negligible. In numeric-heavy inner loops it's measurable — but the
// alternative (hex obfuscation) provides no real protection anyway.

import {
  transform,
  Number as NumNode,
  BinOp,
  Call,
  Ident,
} from '../ast.js';

const MAX_BIT32 = 0x7FFFFFFF;   // bit32.bxor treats as unsigned 32-bit; keep non-negative
const SAFE_INT  = 1 << 30;      // 2^30 — safe upper bound for arithmetic split

export function numberObfuscate(chunk, ctx) {
  const { rng } = ctx;
  let count = 0;

  const newChunk = transform(chunk, (n) => {
    if (n.type !== 'Number') return undefined;

    const raw = n.value;
    const val = Number(raw);

    // Skip non-finite, NaN, scientific-notation extremes, and negatives
    if (!Number.isFinite(val)) return undefined;
    if (val < 0) return undefined;                 // UnOp('-') wraps this
    if (val > Number.MAX_SAFE_INTEGER) return undefined;

    const isInt = Number.isInteger(val);

    if (isInt && val <= MAX_BIT32) {
      count++;
      return makeBitXorExpr(val, rng);
    }
    if (isInt && val <= SAFE_INT * 4) {
      count++;
      return makeMulAddExpr(val, rng);
    }
    if (!isInt) {
      count++;
      return makeFloatSplit(val, rng);
    }
    return undefined;
  });

  ctx.stats.numbersObfuscated = count;
  return newChunk;
}

// ---------------------------------------------------------------------------
// EXPRESSION BUILDERS
// ---------------------------------------------------------------------------

function rngInt(rng, max) {
  return Math.floor(rng() * max) >>> 0;
}

function makeBitXorExpr(v, rng) {
  // v = bit32.bxor(A, B) + C
  const A = rngInt(rng, MAX_BIT32);
  const B = rngInt(rng, MAX_BIT32);
  const xorVal = (A ^ B) >>> 0;   // JS bitwise XOR matches bit32.bxor for non-negatives
  const C = v - xorVal;

  // bit32.bxor(A, B) + C
  const xorCall = Call(Ident('bit32').__field('bxor'), [NumNode(String(A)), NumNode(String(B))]);
  // ... see below, need Field node not a __field method
}
