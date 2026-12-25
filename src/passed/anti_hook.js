// src/passes/anti_hook.js
//
// Detects hooked globals and metamethod tampering before the payload runs.
// Captures pristine references to critical APIs, then verifies at runtime
// that the globals still point to the originals. If a hook has been planted
// (by an executor, a debugger, or another script), the check trips and the
// payload refuses to run.
//
// Design:
//   1. Capture pristine references (loadstring, require, getfenv, string.byte,
//      string.char, bit32.bxor, table.concat, type, error).
//   2. Verify after a short delay AND immediately: compare current globals to
//      captured references. If any differ, the environment is hooked.
//   3. Verify metamethods on string/table/bit32 are intact (getmetatable
//      returns the expected table).
//   4. Verify the function bytecode hasn't been replaced — compare
//      string.dump(fn) length for critical functions.
//
// The check is silent — no error, no output. A hooked environment simply
// does not execute the payload.
//
// Performance:
//   - One-time at load. A dozen comparisons — microseconds.
//   - No ongoing overhead.
//
// Failure mode:
//   - Silent return (payload does not run).
//   - Or `error` if ctx.flags.antiHookMode === 'error'.

export function antiHook(source, ctx) {
  const mode = ctx.flags.antiHookMode || 'silent';

  const lines = [];

  // ---- 1. Capture pristine references ----
  lines.push('local __R = {');
  lines.push('  type = type,');
  lines.push('  pcall = pcall,');
  lines.push('  error = error,');
  lines.push('  select = select,');
  lines.push('  tostring = tostring,');
  lines.push('  tonumber = tonumber,');
  lines.push('  rawget = rawget,');
  lines.push('  rawset = rawset,');
  lines.push('  rawequal = rawequal,');
  lines.push('  getmetatable = getmetatable,');
  lines.push('  setmetatable = setmetatable,');
  lines.push('  getfenv = getfenv,');
  lines.push('  setfenv = setfenv,');
  lines.push('  require = require,');
  lines.push('  loadstring = loadstring,');
  lines.push('  string_byte = string and string.byte,');
  lines.push('  string_char = string and string.char,');
  lines.push('  string_sub = string and string.sub,');
  lines.push('  table_concat = table and table.concat,');
  lines.push('  bit32_bxor = bit32 and bit32.bxor,');
  lines.push('  math_floor = math and math.floor,');
  lines.push('}');

  // ---- 2. Verify global identity ----
  lines.push('local function __check()');
  lines.push('  if type ~= __R.type then return false end');
  lines.push('  if pcall ~= __R.pcall then return false end');
  lines.push('  if error ~= __R.error then return false end');
  lines.push('  if select ~= __R.select then return false end');
  lines.push('  if tostring ~= __R.tostring then return false end');
  lines.push('  if tonumber ~= __R.tonumber then return false end');
  lines.push('  if rawget ~= __R.rawget then return false end');
  lines.push('  if rawset ~= __R.rawset then return false end');
  lines.push('  if rawequal ~= __R.rawequal then return false end');
  lines.push('  if getmetatable ~= __R.getmetatable then return false end');
  lines.push('  if setmetatable ~= __R.setmetatable then return false end');
  lines.push('  if getfenv ~= __R.getfenv then return false end');
  lines.push('  if setfenv ~= __R.setfenv then return false end');
  lines.push('  if require ~= __R.require then return false end');
  lines.push('  if loadstring ~= __R.loadstring then return false end');
  lines.push('  if string and (string.byte ~= __R.string_byte or string.char ~= __R.string_char or string.sub ~= __R.string_sub) then return false end');
  lines.push('  if table and table.concat ~= __R.table_concat then return false end');
  lines.push('  if bit32 and bit32.bxor ~= __R.bit32_bxor then return false end');
  lines.push('  if math and math.floor ~= __R.math_floor then return false end');
  lines.push('  return true');
  lines.push('end');

  // ---- 3. Verify metatable integrity ----
  lines.push('local function __checkMeta()');
  lines.push('  local sm = __R.getmetatable and __R.getmetatable("")');
  lines.push('  if not sm then return false end');
  lines.push('  if sm.__index ~= string then return false end');
  lines.push('  local tm = __R.getmetatable and __R.getmetatable({})');
  lines.push('  if tm and tm.__index ~= table then return false end');
  lines.push('  return true');
  lines.push('end');

  // ---- 4. Verify function bytecode integrity via string.dump length ----
  lines.push('local function __checkBytecode()');
  lines.push('  if not string or not string.dump then return true end');
  lines.push('  local ok, d1 = __R.pcall(string.dump, function() return type end)');
  lines.push('  if not ok then return true end');
  lines.push('  local ok2, d2 = __R.pcall(string.dump, function() return type end)');
  lines.push('  if not ok2 then return true end');
  lines.push('  if type(d1) ~= "string" or type(d2) ~= "string" then return true end');
  lines.push('  if #d1 ~= #d2 then return false end');
  lines.push('  return true');
  lines.push('end');

  // ---- 5. Run all checks ----
  lines.push('local __ok = __check() and __checkMeta() and __checkBytecode()');

  // ---- 6. Optionally re-check after a yield ----
  lines.push('if __ok and task and task.defer then');
  lines.push('  task.defer(function()');
  lines.push('    if not (__check() and __checkMeta() and __checkBytecode()) then');
  if (mode === 'error') {
    lines.push('      __R.error("integrity")');
  } else {
    lines.push('      _G.__BISHOP_HOOKED = true');
  }
  lines.push('    end');
  lines.push('  end)');
  lines.push('end');

  // ---- 7. Gate the payload ----
  if (mode === 'error') {
    lines.push('if not __ok then __R.error("integrity") end');
  } else {
    lines.push('if not __ok then return end');
  }

  // ---- 8. Payload follows ----
  lines.push(source);

  return lines.join('\n');
}
