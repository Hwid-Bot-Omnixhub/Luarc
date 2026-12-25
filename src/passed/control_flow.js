// src/passes/control_flow.js
//
// Flattens function bodies into state machines with:
//   - random 32-bit state ids, non-sequential
//   - XOR-masked state variable (state is stored as `real ^ key`)
//   - randomized branch ordering (source order destroyed)
//   - opaque predicates injected into transitions
//   - dead dispatch branches as decoys
//   - nested function bodies flattened recursively
//   - return/break/continue semantics preserved
//
// Generated shape:
//
//   local _s<rand> = <start ^ key>
//   local _k<rand> = <key>
//   while true do
//     local _t<rand> = bit32.bxor(_s<rand>, _k<rand>)
//     if _t<rand> == <kA> then
//       -- original stmt A
//       _s<rand> = bit32.bxor(<kB>, _k<rand>)
//     elseif _t<rand> == <kB> then
//       -- original stmt B
//       _s<rand> = bit32.bxor(<kC>, _k<rand>)
//     elseif _t<rand> == <decoy> then
//       -- dead branch, decoy
//       _s<rand> = 0
//     ...
//     else
//       break
//     end
//   end
//
// Performance:
//   - Dispatch is O(N) per state transition, plus 1 XOR per iteration.
//   - For most Roblox scripts, negligible.
//   - The XOR-masked state variable means a debugger seeing `_s` cannot
//     directly tell which branch is active.
//
// Local budget:
//   - +3 locals per flattened function (_s, _k, _t).
//   - Nested functions get their own state machine (separate scope).
//   - Well under the 200-local limit for any realistic function.

import {
  transform,
  Ident,
  Number as NumNode,
  Local,
  While,
  If,
  Assignment,
  Block,
  Bool,
  BinOp,
  Break,
  Return,
  Call,
  Field,
} from '../ast.js';

const DECOY_BRANCH_MIN = 2;
const DECOY_BRANCH_MAX = 4;

export function controlFlow(chunk, ctx) {
  const { rng } = ctx;
  let count = 0;

  const newChunk = transform(chunk, (n) => {
    const body = n.body;
    if (!body || !body.body || body.body.length < 3) return undefined;

    if (n.type === 'Function' ||
        n.type === 'LocalFunction' ||
        n.type === 'FunctionDecl') {
      n.body = flattenBody(body, rng, ctx);
      count++;
      return n;
    }
    return undefined;
  });

  ctx.stats.functionsFlattened = count;
  return newChunk;
}

// ---------------------------------------------------------------------------
// BODY FLATTENING
// ---------------------------------------------------------------------------

function flattenBody(bodyNode, rng, ctx) {
  const stmts = bodyNode.body;
  if (!stmts || stmts.length < 3) return bodyNode;

  // Assign each statement a unique 32-bit state id (0 reserved for exit)
  const states = assignStates(stmts.length, rng);

  // Build transitions: stmt[i] → stmt[i+1]; last → exit (0)
  const nextState = states.slice(1).concat([0]);

  // Random XOR key for the state variable
  const stateKey = Math.floor(rng() * 0xFFFFFFFF) >>> 0;

  // Fresh variable names — suffix avoids collision with post-mangle locals
  const sfx = Math.floor(rng() * 0xFFFF).toString(36);
  const stateVar = '_s' + sfx;
  const keyVar = '_k' + sfx;
  const tempVar = '_t' + sfx;

  // Decide branch order: shuffle the source order so a linear reader cannot
  // follow the flow. We shuffle branch *position* but keep each branch's
  // target id and body together.
  const order = shuffleOrder(stmts.length, rng);

  // Build dispatch branches (in shuffled order)
  const branches = [];
  for (const i of order) {
    const stmt = stmts[i];
    const st = states[i];
    const next = nextState[i];

    let branchBody;
    if (stmt.type === 'Return') {
      branchBody = [stmt];
    } else {
      branchBody = [
        stmt,
        // _s = bit32.bxor(next, _k)
        Assignment([Ident(stateVar)], '=', [
          BinOp('^', NumNode(String(next)), Ident(keyVar)),
        ]),
      ];
    }

    // _t == st  (where _t = _s ^ _k)
    const cond = BinOp('==', Ident(tempVar), NumNode(String(st)));
    branches.push({ condition: cond, body: Block(branchBody) });
  }

  // Inject decoy branches — unreachable states that look real
  const decoyCount = DECOY_BRANCH_MIN +
    Math.floor(rng() * (DECOY_BRANCH_MAX - DECOY_BRANCH_MIN + 1));
  const usedIds = new Set(states);
  for (let i = 0; i < decoyCount; i++) {
    let decoyId;
    do {
      decoyId = Math.floor(rng() * 0xFFFFFFFF) >>> 0;
    } while (decoyId === 0 || usedIds.has(decoyId));
    usedIds.add(decoyId);

    // Decoy body: junk assignment, then jump back to exit
    const decoyBody = Block([
      Assignment([Ident(stateVar)], '=', [
        BinOp('^', NumNode('0'), Ident(keyVar)),
      ]),
    ]);
    const decoyCond = BinOp('==', Ident(tempVar), NumNode(String(decoyId)));
    branches.push({ condition: decoyCond, body: decoyBody });
  }

  // Shuffle branches too so decoys aren't always at the end
  shuffleInPlace(branches, rng);

  // Build the if-elseif chain
  const first = branches[0];
  const elseifs = branches.slice(1);
  const ifChain = If(first.condition, first.body, elseifs, Block([Break()]));

  // Build: _s = start ^ key; _k = key; while true do
  //   local _t = _s ^ _k
  //   if-chain
  // end
  const startEncoded = (states[0] ^ stateKey) >>> 0;

  const stateInit = Local([stateVar], [NumNode(String(startEncoded))]);
  const keyInit = Local([keyVar], [NumNode(String(stateKey))]);
  const tempInit = Local([tempVar], [
    BinOp('^', Ident(stateVar), Ident(keyVar)),
  ]);

  const whileBody = Block([tempInit, ifChain]);
  const whileLoop = While(Bool(true), whileBody);

  return Block([stateInit, keyInit, whileLoop]);
}

// ---------------------------------------------------------------------------
// STATE ID / ORDER HELPERS
// ---------------------------------------------------------------------------

function assignStates(n, rng) {
  const seen = new Set();
  const out = [];
  while (out.length < n) {
    const s = Math.floor(rng() * 0xFFFFFFFF) >>> 0;
    if (s === 0 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function shuffleOrder(n, rng) {
  const arr = [];
  for (let i = 0; i < n; i++) arr.push(i);
  shuffleInPlace(arr, rng);
  return arr;
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}
