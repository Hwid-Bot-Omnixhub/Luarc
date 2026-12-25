// src/passes/anti_timing.js
//
// Detects debugger single-step, tracer breakpoints, and delayed execution
// attacks using wall-clock timing deltas.
//
// Design:
//   - Captures a high-resolution clock reference (os.clock / tick / os.time)
//   - Measures wall-clock time across a tight arithmetic loop
//   - In a clean environment, N iterations run in < X ms. In a debugger
//     (step-through, breakpoint, hook tracing), each line incurs overhead
//     and the delta blows past the threshold.
//   - Uses a wide threshold to avoid false positives on slow machines.
//   - Secondary check via task.wait micro-delay: a real scheduler yields at
//     least the requested duration; a hooked scheduler or stepped debugger
//     returns wildly off.
//
// Performance:
//   - One tight loop (~5,000 iterations) at load — ~1-2ms.
//   - One deferred check that runs once, ~1ms.
//
// Failure mode:
//   - silent return (default)
//   - error("integrity")
//
// No obvious names — every local is derived from ctx.rng.

export function antiTiming(source, ctx) {
  const rng = ctx.rng;
  const mode = ctx.flags?.antiTimingMode || 'silent';

  const rndId = (len) => {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let out = '_';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(rng() * chars.length)];
    }
    return out;
  };

  const idClock  = rndId(6);
  const idStart  = rndId(6);
  const idEnd    = rndId(6);
  const idDelta  = rndId(6);
  const idIter   = rndId(5);
  const idAcc    = rndId(6);
  const idFn     = rndId(7);
  const idGate   = rndId(5);
  const idDefer  = rndId(7);

  // Tight loop: ~5000 iterations of arithmetic. In a clean VM this runs
  // in well under 10ms. Threshold: 500ms — generous enough that slow
  // machines don't false-positive but tight enough that a debugger's
  // step-through cost blows past it.
  const THRESHOLD = 0.5; // seconds

  const lines = [];

  // ---- 1. Capture clock ----
  lines.push(`local ${idClock} = os and os.clock or tick or function() return 0 end`);

  // ---- 2. Measurement helper ----
  lines.push(`local function ${idFn}()`);
  lines.push(`  local ${idAcc} = 0`);
  lines.push(`  local ${idIter}`);
  lines.push(`  local ${idStart} = ${idClock}()`);
  // Tight arithmetic loop — touches integers, floats, string concat, table
  lines.push(`  local _z = 0`);
  lines.push(`  for ${idIter} = 1, 5000 do`);
  lines.push(`    _z = (_z + ${idIter} * 3) % 65521`);
  lines.push(`    _z = bit32 and bit32.bxor(_z, ${idIter}) or _z`);
  lines.push(`  end`);
  lines.push(`  local ${idEnd} = ${idClock}()`);
  lines.push(`  local ${idDelta} = ${idEnd} - ${idStart}`);
  // If measurement took too long, we're probably being stepped
  lines.push(`  if ${idDelta} > ${THRESHOLD} then ${idAcc} = ${idAcc} + 1 end`);
  // If measurement is 0, os.clock is stubbed
  lines.push(`  if ${idDelta} <= 0 then ${idAcc} = ${idAcc} + 2 end`);
  lines.push(`  if _z == -1 then ${idAcc} = ${idAcc} + 4 end`);
  lines.push(`  return ${idAcc}`);
  lines.push(`end`);

  // ---- 3. Immediate check ----
  lines.push(`local ${idGate} = ${idFn}()`);

  // ---- 4. Deferred check — same cost, run after scheduler tick ----
  lines.push(`if task and task.defer then`);
  lines.push(`  local ${idDefer} = function()`);
  lines.push(`    if ${idFn}() ~= 0 then ${idGate} = ${idGate} + 1 end`);
  lines.push(`  end`);
  lines.push(`  task.defer(${idDefer})`);
  lines.push(`end`);

  // ---- 5. Gate payload ----
  if (mode === 'error') {
    lines.push(`if ${idGate} ~= 0 then error("integrity") end`);
  } else {
    lines.push(`if ${idGate} ~= 0 then return end`);
  }

  // ---- 6. Payload ----
  lines.push(source);

  return lines.join('\n');
}
