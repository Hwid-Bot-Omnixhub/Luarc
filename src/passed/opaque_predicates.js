// src/passes/opaque_predicates.js
//
// Injects always-true / always-false conditions that a static reader cannot
// resolve without running the code. Two forms:
//
//   1. Arithmetic identity:
//        (a * b + c) % d == (a * b + c) % d        -- always true
//        ((x * x) - x) % 2 == 0                   -- always true (x*(x-1) even)
//        bit32.bxor(x, x) == 0                    -- always true
//
//   2. String identity:
//        ("prefix" .. "suffix"):len() == N        -- always true
//        ("abc"):sub(1, 1) == "a"                 -- always true
//
// Wrapping pattern (true-predicate):
//
//   if <opaque-true> then
//     -- original statement, split into two branches
//   else
//     -- dead branch (never runs), same shape as then-branch
//   end
//
// Rewritten as:
//
//   if <opaque-true> then
//     if <opaque-true> then -- original stmt
//     else -- decoy copy
//     end
//   else
//     -- decoy copy
//   end
//
// Wrapping targets:
//   - `Local` statements
//   - `Assignment`
//   - `CallStmt`
//   - `Return` (skipped: wrapping return changes semantics)
//   - `If`, `While`, `For` (skipped: wrapping blocks changes flow)
//
// The pass wraps a bounded number of statements — configurable via ctx.flags.
// Default: every 3rd eligible statement gets wrapped.

import {
  transform,
  Ident,
  Number as NumNode,
  String as StrNode,
  Bool,
  If,
  Block,
  BinOp,
  UnOp,
  Call,
  Field,
  Index,
  MethodCall,
  Local,
  Assignment,
  CallStmt,
} from '../ast.js';

export function opaquePredicates(chunk, ctx) {
  const { rng, flags } = ctx;
  let count = 0;

  // Density: wrap every Nth eligible statement. Higher = fewer wrappers.
  const density = flags.opaqueDensity ?? 3;

  // Use a counter that persists across scopes so density is global.
  ctx._opaqueCounter = 0;

  const newChunk = transform(chunk, (n) => {
    if (n.type !== 'Block') return undefined;
    if (!Array.isArray(n.body)) return undefined;

    const out = [];
    for (const stmt of n.body) {
      ctx._opaqueCounter++;
      const eligible = isEligible(stmt);
      const shouldWrap =
        eligible && (ctx._opaqueCounter % density === 0);

      if (!shouldWrap) {
        out.push(stmt);
        continue;
      }

      // Build opaque predicate + decoy
      const predicate = buildOpaquePredicate(rng);
      const decoy = buildDecoyStatement(stmt, rng);

      // if <predicate> then <stmt> else <decoy> end
      const wrapped = If(
        predicate,
        Block([stmt]),
        [],
        Block([decoy])
      );
      out.push(wrapped);
      count++;
    }
    n.body = out;
    return n;
  });

  ctx.stats.opaquePredicates = count;
  return newChunk;
}

// ---------------------------------------------------------------------------
// ELIGIBILITY
// ---------------------------------------------------------------------------

function isEligible(stmt) {
  if (!stmt) return false;
  switch (stmt.type) {
    case 'Local':
    case 'Assignment':
    case 'CallStmt':
      return true;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// OPAQUE PREDICATE CONSTRUCTION
// ---------------------------------------------------------------------------

function buildOpaquePredicate(rng) {
  const kind = Math.floor(rng() * 3);
  switch (kind) {
    case 0: return buildBitXorIdentity(rng);
    case 1: return buildMulModIdentity(rng);
    case 2: return buildStringIdentity(rng);
    default: return buildBitXorIdentity(rng);
  }
}

// (bit32.bxor(x, x) == 0)  -- always true for any integer x
function buildBitXorIdentity(rng) {
  const x = Math.floor(rng() * 0xFFFF) + 1;
  const call = Call(
    Field(Ident('bit32'), 'bxor'),
    [NumNode(String(x)), NumNode(String(x))]
  );
  return BinOp('==', call, NumNode('0'));
}

// ((x * (x - 1)) % 2) == 0  -- always true: product of consecutive ints is even
function buildMulModIdentity(rng) {
  const x = Math.floor(rng() * 0xFFFF) + 2;
  const mul = BinOp('*',
    NumNode(String(x)),
    BinOp('-', NumNode(String(x)), NumNode('1'))
  );
  const mod = BinOp('%', mul, NumNode('2'));
  return BinOp('==', mod, NumNode('0'));
}

// ("<rand-prefix><rand-suffix>"):len() == <len>  -- always true
function buildStringIdentity(rng) {
  const n = Math.floor(rng() * 10) + 4;
  let s = '';
  for (let i = 0; i < n; i++) {
    s += String.fromCharCode(97 + Math.floor(rng() * 26));
  }
  const call = MethodCall(StrNode(s), 'len', []);
  return BinOp('==', call, NumNode(String(n)));
}

// ---------------------------------------------------------------------------
// DECOY CONSTRUCTION
// ---------------------------------------------------------------------------

function buildDecoyStatement(stmt, rng) {
  // Decoy returns a statement that looks plausibly like the original but
  // does something harmless. It never executes (else-branch of a
  // true predicate), but a static reader sees it and gets confused.
  const n = Math.floor(rng() * 999) + 1;
  switch (stmt.type) {
    case 'Local':
      return Local(['_d' + n], [NumNode(String(n))]);
    case 'Assignment':
      return Assignment([Ident('_d' + n)], '=', [NumNode(String(n))]);
    case 'CallStmt':
      return CallStmt(
        Call(Ident('type'), [NumNode(String(n))])
      );
    default:
      return CallStmt(
        Call(Ident('type'), [NumNode(String(n))])
      );
  }
}
