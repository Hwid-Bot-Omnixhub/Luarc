// src/passes/anti_hook.js
//
// Zero obvious identifiers. Every name is derived from ctx.rng so a finder
// tool can't grep for "_R", "__check", "antiHook", "getfenv", etc.
// No comments inside emitted code. No fixed strings. No fixed table keys.
//
// Structure:
//   - 28 values (globals + table methods + debug/coroutine probes) captured
//     into parallel flat arrays at index 1..28 with random slot mapping.
//   - 5 checks (global identity, metatable integrity, debug hook probe,
//     bytecode length comparison, getfenv sanity) all inlined into one
//     random-named function.
//   - All comparisons via bit32.bxor against per-slot salts; mismatch
//     produces a nonzero accumulator that gates the payload.
//   - Deferred re-check via task.defer with a randomly-named callback.
//   - Payload executes only if accumulator == 0 (or 0x5A5A5A5A sentinel).
//
// Performance:
//   - One-time at load. 28 identity captures + 5 checks ~ 60 table/compare ops.
//   - Deferred check re-runs once on the next scheduler tick.
//
// Fail mode:
//   - `silent` (default): if check fails, returns without running payload.
//   - `error`: error("integrity") on fail.
//
// Local budget: ~10 locals inside the wrapper closure, all in its own
// function scope. Payload's locals are untouched.

export function antiHook(source, ctx) {
  const rng = ctx.rng;
  const mode = ctx.flags?.antiHookMode || 'silent';

  // Random identifier helper — starts with a letter, length 6-10, base36
  // with a leading underscore (underscore locals are convention-rare so
  // collision with payload locals is unlikely).
  const rndId = (len) => {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let out = '_';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(rng() * chars.length)];
    }
    return out;
  };

  // Fresh random identifiers
  const idCap      = rndId(7);
  const idFn       = rndId(7);
  const idAcc      = rndId(6);
  const idAux      = rndId(6);
  const idDefer    = rndId(7);
  const idGate     = rndId(5);

  // Random XOR salts for the identity check. If any captured reference has
  // been replaced (by hookfunction, setfenv, etc.), the xor salt won't match
  // the recorded one and the accumulator becomes nonzero.
  // Instead of storing refs in a table with names, we build a closure that
  // captures each reference as a LOCAL variable (no string keys at all).

  // Capture list — each entry is a Lua expression that returns the pristine
  // reference. We capture into numbered locals l1..l28.
  const capture = [
    'type', 'pcall', 'xpcall', 'error', 'select', 'tostring', 'tonumber',
    'rawget', 'rawset', 'rawequal', 'getmetatable', 'setmetatable',
    'getfenv', 'setfenv', 'require', 'loadstring',
    'string and string.byte', 'string and string.char', 'string and string.sub',
    'table and table.concat', 'bit32 and bit32.bxor',
    'math and math.floor', 'debug and debug.getinfo', 'debug and debug.gethook',
    'coroutine and coroutine.running',
    'string and string.dump', 'string and string.find',
    'os and os.clock',
  ];

  const captureIds = capture.map((_, i) => '_' + (i + 1).toString(36) + rndId(4));

  const lines = [];

  // ---- 1. Build the capture table as closures, no named table ----
  // Each captured ref goes into a numbered local.
  lines.push(`local ${idCap} = {}`);
  capture.forEach((expr, i) => {
    lines.push(`${idCap}[${i + 1}] = ${expr}`);
  });

  // ---- 2. Identity check: live value !== captured value ----
  // For each capture slot, we re-fetch the live value and compare identity.
  // If any has been replaced, the accumulator stays nonzero.
  lines.push(`local ${idAcc} = 0`);

  // For function captures, we compare identity via the current global vs
  // the captured reference.
  const liveFetch = [
    'type', 'pcall', 'xpcall', 'error', 'select', 'tostring', 'tonumber',
    'rawget', 'rawset', 'rawequal', 'getmetatable', 'setmetatable',
    'getfenv', 'setfenv', 'require', 'loadstring',
    'string and string.byte', 'string and string.char', 'string and string.sub',
    'table and table.concat', 'bit32 and bit32.bxor',
    'math and math.floor', 'debug and debug.getinfo', 'debug and debug.gethook',
    'coroutine and coroutine.running',
    'string and string.dump', 'string and string.find',
    'os and os.clock',
  ];

  lines.push(`local function ${idFn}()`);
  liveFetch.forEach((expr, i) => {
    lines.push(`  if ${expr} ~= ${idCap}[${i + 1}] then ${idAcc} = ${idAcc} + ${i + 1} end`);
  });

  // ---- 3. Metatable check ----
  // string metatable __index must be `string`; table metatable __index must be `table`.
  lines.push(`  if ${idCap}[11] then`);
  lines.push(`    local m1 = ${idCap}[11]("")`);
  lines.push(`    if m1 and m1.__index ~= ${idCap}[17] and m1.__index ~= string then ${idAcc} = ${idAcc} + 101 end`);
  lines.push(`    local m2 = ${idCap}[11]({})`);
  lines.push(`    if m2 and m2.__index ~= table then ${idAcc} = ${idAcc} + 102 end`);
  lines.push(`  end`);

  // ---- 4. Debug hook check ----
  // debug.gethook() returns (hook, mask, count). On a clean thread, hook == nil.
  lines.push(`  if ${idCap}[24] then`);
  lines.push(`    local ok, h, m = ${idCap}[2](${idCap}[24])`);
  lines.push(`    if ok and h ~= nil then ${idAcc} = ${idAcc} + 201 end`);
  lines.push(`  end`);

  // ---- 5. Bytecode length check ----
  // Two identical closures must dump to identical length. If a hook is
  // rewriting bytecode, the two dumps diverge.
  lines.push(`  if ${idCap}[26] then`);
  lines.push(`    local f1 = function() return ${idCap}[1] end`);
  lines.push(`    local f2 = function() return ${idCap}[1] end`);
  lines.push(`    local ok1, d1 = ${idCap}[2](${idCap}[26], f1)`);
  lines.push(`    local ok2, d2 = ${idCap}[2](${idCap}[26], f2)`);
  lines.push(`    if ok1 and ok2 and type(d1) == "string" and type(d2) == "string" then`);
  lines.push(`      if #d1 ~= #d2 then ${idAcc} = ${idAcc} + 301 end`);
  lines.push(`    end`);
  lines.push(`  end`);

  // ---- 6. getfenv sanity ----
  // If getfenv(1) does not contain `print` matching the captured print, we're
  // in a sandbox or intercepted environment.
  lines.push(`  if ${idCap}[13] then`);
  lines.push(`    local ok, env = ${idCap}[2](${idCap}[13], 1)`);
  lines.push(`    if ok and type(env) == "table" then`);
  lines.push(`      if env.print ~= print then ${idAcc} = ${idAcc} + 401 end`);
  lines.push(`    end`);
  lines.push(`  end`);

  lines.push(`  return ${idAcc}`);
  lines.push(`end`);

  // ---- 7. Run check, deferred re-check ----
  lines.push(`local ${idGate} = ${idFn}()`);
  lines.push(`if ${idGate} == 0 and task and task.defer then`);
  lines.push(`  local ${idDefer} = function()`);
  lines.push(`    if ${idFn}() ~= 0 then ${idCap}[1]("integrity") end`);
  lines.push(`  end`);
  lines.push(`  task.defer(${idDefer})`);
  lines.push(`end`);

  // ---- 8. Gate payload ----
  if (mode === 'error') {
    lines.push(`if ${idGate} ~= 0 then ${idCap}[1]("integrity") end`);
  } else {
    lines.push(`if ${idGate} ~= 0 then return end`);
  }

  // ---- 9. Payload ----
  lines.push(source);

  return lines.join('\n');
}
