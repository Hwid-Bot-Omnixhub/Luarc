// src/passes/dead_code.js
//
// Injects unreachable code blocks that are filled with junk arithmetic,
// decoy symbol strings, fake function calls, and dead branches. The junk
// never executes because every block is guarded by an opaque false predicate.
//
// Generated shape:
//
//   if <opaque-false> then
//     local _j1 = (123 * 456 + 789) % 7
//     local _j2 = "@#$_[]{}|=<>~!?*"
//     local _j3 = { 1, 2, 3, k = "abc" }
//     local _j4 = bit32.bxor(123, 456)
//     ...
//   end
//
// Opaque false predicates:
//   - (x * x + 1) % 2 == 0      -- x^2+1 is always odd for integer x
//   - bit32.bxor(x, x) == 1     -- always false for any integer x
//   - ("aaa"):len() == 4        -- always false (len is 3)
//
// The dead code itself is capped at ctx.flags.deadCodeBudget bytes.
// Default budget: 8KB. Junk per function is scaled proportionally.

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
  MethodCall,
  Local,
  Assignment,
} from '../ast.js';

const DEFAULT_BUDGET = 8192;
const SYMBOL_POOL = '@#$_[]{}|=<>~!?*+-.,:;^%&/';

export function deadCode(chunk, ctx) {
  const { rng, flags } = ctx;
  let count = 0;
  let bytesGenerated = 0;
  const budget = flags.deadCodeBudget ?? DEFAULT_BUDGET;

  const newChunk = transform(chunk, (n) => {
    if (n.type !== 'Block') return undefined;
    if (!Array.isArray(n.body) || n.body.length === 0) return undefined;

    // Inject one dead block per function body / large block
    const injected = injectDeadBlock(n.body, rng, budget - bytesGenerated);
    if (injected) {
      bytesGenerated += injected.bytes;
      count++;
    }
    return n;
  });

  ctx.stats.deadBlocks = count;
  return newChunk;
}

// ---------------------------------------------------------------------------
// DEAD BLOCK INJECTION
// ---------------------------------------------------------------------------

function injectDeadBlock(body, rng, remainingBudget) {
  if (remainingBudget < 200) return null;
  if (body.length < 2) return null;

  const budget = Math.min(remainingBudget, 1024);
  const lines = [];
  let size = 0;
  let i = 0;

  // Generate junk statements until we hit budget
  while (size < budget - 100) {
    const kind = Math.floor(rng() * 5);
    let junk;
    switch (kind) {
      case 0: {
        // arithmetic junk
        const a = Math.floor(rng() * 999) + 1;
        const b = Math.floor(rng() * 999) + 1;
        const c = Math.floor(rng() * 999) + 1;
        const d = Math.floor(rng() * 251) + 2;
        junk = Local(['_j' + i], [
          BinOp('%',
            BinOp('+',
              BinOp('*', NumNode(String(a)), NumNode(String(b))),
              NumNode(String(c))),
            NumNode(String(d)))
        ]);
        break;
      }
      case 1: {
        // symbol string junk
        const s = randomSymbols(rng, 6, 30);
        junk = Local(['_j' + i], [StrNode(s)]);
        break;
      }
      case 2: {
        // bit32.bxor arithmetic
        const a = Math.floor(rng() * 999) + 1;
        const b = Math.floor(rng() * 999) + 1;
        junk = Local(['_j' + i], [
          Call(Field(Ident('bit32'), 'bxor'),
            [NumNode(String(a)), NumNode(String(b))])
        ]);
        break;
      }
      case 3: {
        // fake table literal
        const fields = [];
        for (let k = 0; k < 3; k++) {
          fields.push({
            kind: 'array',
            value: NumNode(String(Math.floor(rng() * 99))),
          });
        }
        junk = Local(['_j' + i], [
          { type: 'Table', fields },
        ]);
        break;
      }
      case 4: {
        // string length check
        const s = randomSymbols(rng, 4, 12);
        junk = Local(['_j' + i], [
          UnOp('#', StrNode(s)),
        ]);
        break;
      }
    }
    lines.push(junk);
    size += estimateStmtSize(junk);
    i++;
  }

  if (lines.length === 0) return null;

  // Guard with opaque false predicate
  const predicate = buildOpaqueFalse(rng);
  const deadBlock = If(predicate, Block(lines), [], null);

  // Insert at a random position in the body
  const insertAt = Math.floor(rng() * (body.length + 1));
  body.splice(insertAt, 0, deadBlock);

  return { bytes: size };
}

// ---------------------------------------------------------------------------
// OPAQUE FALSE PREDICATES
// ---------------------------------------------------------------------------

function buildOpaqueFalse(rng) {
  const kind = Math.floor(rng() * 3);
  switch (kind) {
    case 0: {
      // (x * x + 1) % 2 == 0  -- always false: x^2+1 is always odd
      const x = Math.floor(rng() * 0xFFFF) + 1;
      const sq = BinOp('*', NumNode(String(x)), NumNode(String(x)));
      const plus = BinOp('+', sq, NumNode('1'));
      const mod = BinOp('%', plus, NumNode('2'));
      return BinOp('==', mod, NumNode('0'));
    }
    case 1: {
      // bit32.bxor(x, x) == 1  -- always false
      const x = Math.floor(rng() * 0xFFFF) + 1;
      const call = Call(
        Field(Ident('bit32'), 'bxor'),
        [NumNode(String(x)), NumNode(String(x))]
      );
      return BinOp('==', call, NumNode('1'));
    }
    case 2: {
      // ("aaa"):len() == 4  -- always false
      const n = Math.floor(rng() * 5) + 3;
      let s = '';
      for (let i = 0; i < n; i++) {
        s += String.fromCharCode(97 + Math.floor(rng() * 26));
      }
      const len = MethodCall(StrNode(s), 'len', []);
      return BinOp('==', len, NumNode(String(n + 1)));
    }
    default:
      return BinOp('==', NumNode('1'), NumNode('2'));
  }
}

// ---------------------------------------------------------------------------
// UTILITIES
// ---------------------------------------------------------------------------

function randomSymbols(rng, min, max) {
  const n = Math.floor(rng() * (max - min + 1)) + min;
  let out = '';
  for (let i = 0; i < n; i++) {
    out += SYMBOL_POOL[Math.floor(rng() * SYMBOL_POOL.length)];
  }
  return out;
}

function estimateStmtSize(stmt) {
  // Rough byte estimate — enough for budget accounting.
  // Actual emitted size may differ by ±20%, which is fine.
  if (!stmt) return 0;
  if (typeof stmt === 'string') return stmt.length;
  let size = 8; // base overhead
  for (const [k, v] of Object.entries(stmt)) {
    if (k === 'type') continue;
    if (typeof v === 'string') size += v.length + 2;
    else if (typeof v === 'number') size += 4;
    else if (Array.isArray(v)) {
      for (const item of v) size += estimateStmtSize(item);
    } else if (v && typeof v === 'object') {
      size += estimateStmtSize(v);
    }
  }
  return size;
}
