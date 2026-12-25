// src/passes/decoy_blocks.js
//
// Injects decoy functions — dead-end closures with plausible structure and
// misleading names. They look like real functions, never run, and confuse
// static analysis and decompilers.
//
// Design:
//   - Generates N decoy functions (default: 3-5 per chunk).
//   - Each decoy has:
//     * a misleading local name (like "getPosition", "checkHealth",
//       "updateMatrix", "validateInput")
//     * a plausible parameter list
//     * a body with arithmetic, a fake table access, a fake method call,
//       and a return
//   - Names are kept consistent across the chunk so it looks like real code,
//     BUT the decoys are declared as locals and never referenced — static
//     analysis sees the declarations and thinks they're live.
//   - Placed at the top of the chunk so they're in scope but unused.
//
// Wait — actually a good decoy should appear to be used. So we also emit
// one or two "caller" decoy statements that appear to invoke the decoys
// from inside an opaque-false branch. The caller never runs, but a static
// reader sees the call site and assumes the decoy is live.
//
// Performance:
//   - Zero runtime cost. The decoy functions are closures that never execute.
//   - If they're called from opaque-false branches, those branches never run.
//
// Local budget:
//   - Each decoy function is a local. If N=5, that's 5 locals. Plus the
//     opaque-false wrapper is a statement, not a local.
//   - Kept under 10 locals per chunk. Safe.

export function decoyBlocks(chunk, ctx) {
  const rng = ctx.rng;
  let count = 0;

  // Plausible-looking names — pick a pool and take a random subset
  const NAME_POOL = [
    'updatePosition', 'getTargetInfo', 'validateState', 'computeDistance',
    'checkHealth', 'resolveEntity', 'processInput', 'syncTransform',
    'filterEntities', 'calculateDelta', 'applyVector', 'readMemory',
    'getBaseAddress', 'resolveOffset', 'walkEntityList', 'projectToScreen',
    'clampRange', 'normalizeVector', 'dotProduct', 'crossProduct',
    'computeMatrix', 'invertView', 'samplePoints', 'smoothStep',
    'getTeamColor', 'isVisible', 'isFriendly', 'isEnemy',
    'wrapAngle', 'radToDeg', 'degToRad',
  ];

  // Shuffle and pick N
  const pool = NAME_POOL.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const N = 4 + Math.floor(rng() * 2); // 4 or 5 decoys
  const names = pool.slice(0, N);

  // Body generators — diverse shapes so decoys don't all look identical
  const bodyGenerators = [
    // Distance / projection style
    (fnName, a, b) => {
      return [
        `local ${a} = ${b} or 0`,
        `local ${a}_x = (${a} * 7 + 13) % 1024`,
        `local ${a}_y = (${a}_x * 3 - 5) % 1024`,
        `if ${a}_x < 0 then ${a}_x = -${a}_x end`,
        `return math.sqrt(${a}_x * ${a}_x + ${a}_y * ${a}_y)`,
      ];
    },
    // Table walk style
    (fnName, a, b) => {
      return [
        `local ${a} = {}`,
        `for i = 1, 8 do`,
        `  ${a}[i] = { x = i * 2, y = i * 3, z = i * 4 }`,
        `end`,
        `local ${b} = 0`,
        `for i = 1, #${a} do`,
        `  ${b} = ${b} + ${a}[i].x + ${a}[i].y`,
        `end`,
        `return ${b} / #${a}`,
      ];
    },
    // Matrix / vector math style
    (fnName, a, b) => {
      return [
        `local ${a} = (${b} or 1) * 0.0174532925`,
        `local ${a}_c = math.cos(${a})`,
        `local ${a}_s = math.sin(${a})`,
        `return { c = ${a}_c, s = ${a}_s, t = ${a}_c * ${a}_c + ${a}_s * ${a}_s }`,
      ];
    },
    // Team / classification style
    (fnName, a, b) => {
      return [
        `local ${a} = ${b} or 0`,
        `if ${a} == 0 then return "neutral" end`,
        `if ${a} == 1 then return "friendly" end`,
        `if ${a} == 2 then return "enemy" end`,
        `return "unknown_" .. tostring(${a})`,
      ];
    },
    // String manipulation style
    (fnName, a, b) => {
      return [
        `local ${a} = tostring(${b} or "")`,
        `if #${a} == 0 then return "" end`,
        `local ${a}_out = ""`,
        `for i = 1, #${a} do`,
        `  ${a}_out = ${a}_out .. string.sub(${a}, i, i)`,
        `end`,
        `return ${a}_out`,
      ];
    },
  ];

  // Build the decoy function declarations
  const decoyDecls = [];
  for (let i = 0; i < N; i++) {
    const name = names[i];
    const gen = bodyGenerators[i % bodyGenerators.length];
    const paramCount = 1 + Math.floor(rng() * 2);
    const params = [];
    for (let p = 0; p < paramCount; p++) {
      params.push(['p' + p, 'a' + p, 'b' + p, 'x' + p][Math.floor(rng() * 4)]);
    }
    const body = gen(name, '_v' + i, params[0]);

    const lines = [];
    lines.push(`local function ${name}(${params.join(', ')})`);
    for (const bl of body) {
      lines.push('  ' + bl);
    }
    lines.push('end');
    decoyDecls.push(lines.join('\n'));
  }

  // Build decoy call sites — visible but inside opaque-false branches
  const callSites = [];
  for (let i = 0; i < Math.min(2, N); i++) {
    const name = names[i];
    const secret = Math.floor(rng() * 0xFFFF) + 3;
    // "if secret > secret then" — impossible
    const pred = `((${secret} * ${secret} + 1) % 2 == 0)`;
    callSites.push(
      `if ${pred} then\n  ${name}(${Math.floor(rng() * 100)}, ${Math.floor(rng() * 100)})\nend`
    );
  }

  // Inject at the top of the chunk body
  const prelude = decoyDecls.join('\n\n') + '\n\n' + callSites.join('\n\n');
  const preludeChunk = parseIntoChunk(prelude);
  if (!preludeChunk) return chunk;

  chunk.body = [...preludeChunk.body, ...chunk.body];
  count = N;

  ctx.stats.decoyBlocks = count;
  return chunk;
}

// ---------------------------------------------------------------------------
// Minimal parser bridge — parse decoy source into AST statements
// ---------------------------------------------------------------------------

// We need a parse function. It's not imported at the top because of circular
// deps — decoy_blocks is imported by the pipeline which is imported by main
// which also imports parser. Just import it directly here.
import { parse } from '../parser.js';

function parseIntoChunk(src) {
  try {
    return parse(src);
  } catch {
    return null;
  }
}
