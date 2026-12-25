// src/passes/control_flow.js
//
// Flattens function bodies into state machines.
//
//   local _s<rand> = <start>
//   while true do
//     if _s<rand> == <k1> then
//       -- original stmt 1
//       _s<rand> = <k2>
//     elseif _s<rand> == <k2> then
//       -- original stmt 2
//       _s<rand> = <k3>
//     ...
//     else
//       break
//     end
//   end
//
// State values are random 32-bit unsigned integers, non-sequential.
// Start state is chosen randomly from the state set.
//
// Statements that end with `return` exit the function — no `_s = ...` after.
// Nested loops inside original statements keep their own break/continue
// semantics — those keywords act on the innermost loop.
//
// Performance:
//   - Dispatch is O(N) per state transition (if-elseif chain).
//   - For most Roblox scripts this is negligible.
//   - For hot functions with many statements, measurable overhead.
//
// Local budget: +1 local per flattened function (_s<rand>). Nested functions
// get their own state machine. Total locals per function well under 200.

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
} from '../ast.js';

export function controlFlow(chunk, ctx) {
  const { rng } = ctx;
  let count = 0;

  const newChunk = transform(chunk, (n) => {
    const body = n.body;
    if (!body || !body.body || body.body.length < 3) return undefined;

    if (n.type === 'Function' ||
        n.type === 'LocalFunction' ||
        n.type === 'FunctionDecl') {
      n.body = flattenBody(body, rng);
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

function flattenBody(bodyNode, rng) {
  const stmts = bodyNode.body;
  if (!stmts || stmts.length < 3) return bodyNode;

  const states = assignStates(stmts.length, rng);
  const nextState = states.slice(1).concat([0]);

  const stateVar = '_s' + Math.floor(rng() * 0xFFFF).toString(36);
  const startState = states[0];

  const branches = [];
  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i];
    const st = states[i];
    const next = nextState[i];

    let branchBody;
    if (stmt.type === 'Return') {
      branchBody = [stmt];
    } else {
      branchBody = [
        stmt,
        Assignment([Ident(stateVar)], '=', [NumNode(String(next))]),
      ];
    }

    const cond = BinOp('==', Ident(stateVar), NumNode(String(st)));
    branches.push({ condition: cond, body: Block(branchBody) });
  }

  const first = branches[0];
  const elseifs = branches.slice(1);
  const ifChain = If(first.condition, first.body, elseifs, Block([Break()]));

  const stateInit = Local([stateVar], [NumNode(String(startState))]);
  const whileLoop = While(Bool(true), Block([ifChain]));

  return Block([stateInit, whileLoop]);
}

// ---------------------------------------------------------------------------
// HELPERS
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
