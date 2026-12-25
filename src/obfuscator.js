// src/obfuscator.js — Bishop Luau Obfuscator pipeline orchestrator
//
// Pipeline:
//   source
//     ├─ expandMacros            (string, pre-parse)
//     ├─ lex + parse             → AST
//     ├─ AST passes              (identifier_mangle, control_flow, opaque_predicates,
//     │                            dead_code, number_obfuscate, string_encrypt, decoy_blocks)
//     ├─ emit                    → obfuscated Luau source
//     ├─ protection wrappers     (anti_tamper, anti_hook, anti_timing, watermark)
//     ├─ encode + runtime wrap   → final Luau script
//   final

import { parse } from './parser.js';
import { emitChunk } from './emitter.js';
import { RUNTIME_SOURCE } from './vm_runtime.js';
import { runPass } from './passes/_registry.js';
import { PRESETS, resolveFlags } from './presets.js';
import { mulberry32, seedFromString, hashString, encodePayload } from './util.js';

const PASS_ORDER = [
  // AST passes — run on the parsed chunk
  { name: 'identifier_mangle', phase: 'ast', module: './passes/identifier_mangle.js' },
  { name: 'control_flow',      phase: 'ast', module: './passes/control_flow.js' },
  { name: 'opaque_predicates', phase: 'ast', module: './passes/opaque_predicates.js' },
  { name: 'dead_code',         phase: 'ast', module: './passes/dead_code.js' },
  { name: 'number_obfuscate',  phase: 'ast', module: './passes/number_obfuscate.js' },
  { name: 'string_encrypt',    phase: 'ast', module: './passes/string_encrypt.js' },
  { name: 'decoy_blocks',      phase: 'ast', module: './passes/decoy_blocks.js' },
];

const PROTECTION_ORDER = [
  // Post-emit source wrappers
  { name: 'anti_tamper', phase: 'source', module: './passes/anti_tamper.js' },
  { name: 'anti_hook',   phase: 'source', module: './passes/anti_hook.js' },
  { name: 'anti_timing', phase: 'source', module: './passes/anti_timing.js' },
  { name: 'watermark',   phase: 'source', module: './passes/watermark.js' },
];

// ============================================================================
// PUBLIC: runPipeline
// ============================================================================

export function runPipeline(source, options = {}) {
  const {
    flags: userFlags = {},
    seed: rawSeed = 0x1337,
    preset = 'maximum',
    deterministic = false,
  } = options;

  const presetFlags = PRESETS[preset] || {};
  const flags = resolveFlags(presetFlags, userFlags);

  const startTime = performance.now();

  // Seed → PRNG for deterministic obfuscation
  const seed = deterministic ? (rawSeed >>> 0) : (Math.random() * 0xffffffff) >>> 0;
  const rng = mulberry32(seed);

  const ctx = {
    rng,
    seed,
    flags,
    preset,
    stats: {
      stringsEncoded: 0,
      numbersObfuscated: 0,
      identifiersRenamed: 0,
      opaquePredicates: 0,
      deadBlocks: 0,
      decoyBlocks: 0,
      functionsFlattened: 0,
      buildId: '',
    },
  };

  // ---- 1. macro expansion (string, pre-parse) ----
  let src = source;
  if (flags.macro) {
    src = runMacroExpansion(src, ctx);
  }

  // ---- 2. parse ----
  let chunk;
  try {
    chunk = parse(src);
  } catch (err) {
    throw new Error(`parse failed: ${err.message}`);
  }

  // ---- 3. AST passes ----
  const activeFlags = { ...flags };
  for (const pass of PASS_ORDER) {
    if (!flags[pass.name]) continue;
    try {
      chunk = runPass(pass, chunk, ctx);
      activeFlags[pass.name] = true;
    } catch (err) {
      // A failed pass should not abort the pipeline — degrade gracefully
      console.warn(`pass ${pass.name} failed: ${err.message}`);
      activeFlags[pass.name] = false;
    }
  }

  // ---- 4. emit ----
  let outSource;
  try {
    outSource = emitChunk(chunk);
  } catch (err) {
    throw new Error(`emit failed: ${err.message}`);
  }

  // ---- 5. protection wrappers (source-level) ----
  for (const pass of PROTECTION_ORDER) {
    if (!flags[pass.name]) continue;
    try {
      outSource = runPass(pass, outSource, ctx);
      activeFlags[pass.name] = true;
    } catch (err) {
      console.warn(`protection ${pass.name} failed: ${err.message}`);
      activeFlags[pass.name] = false;
    }
  }

  // ---- 6. encode + runtime wrap ----
  const finalCode = wrapWithRuntime(outSource, ctx, flags);

  // ---- 7. stats ----
  const elapsed = performance.now() - startTime;
  ctx.stats.elapsedMs = elapsed;

  return {
    code: finalCode,
    activeFlags,
    stats: ctx.stats,
    seed,
  };
}

// ============================================================================
// MACRO EXPANSION (pre-parse, string-level)
// ============================================================================

function runMacroExpansion(src, ctx) {
  // --[[@macro name value]] or --[[@macro name=value]]
  // Substitutes `__name__` tokens throughout the source with `value`.
  const macroRe = /--\[\[@macro\s+([A-Za-z_][A-Za-z0-9_]*)\s*[=]?\s*([^\]]*?)\]\]/g;
  const macros = new Map();
  let m;
  while ((m = macroRe.exec(src)) !== null) {
    macros.set(m[1], m[2].trim());
  }
  if (macros.size === 0) return src;

  // Remove macro declarations
  src = src.replace(macroRe, '');

  // Replace __name__ tokens with values
  let out = src;
  for (const [name, value] of macros) {
    const token = '__' + name + '__';
    out = out.split(token).join(value);
  }
  ctx.stats.macrosExpanded = macros.size;
  return out;
}

// ============================================================================
// RUNTIME WRAPPER
// ============================================================================

function wrapWithRuntime(obfuscatedSource, ctx, flags) {
  // Encode the obfuscated source as a blob so the payload isn't readable
  // directly in the final script. The runtime reconstructs and loadstrings it.
  const buildId = computeBuildId(obfuscatedSource, ctx.seed);
  ctx.stats.buildId = buildId;

  const encoded = encodePayload(obfuscatedSource, ctx.seed, buildId);

  // The runtime is a Luau script that:
  //   1. Captures pristine references to critical globals
  //   2. Decodes the payload
  //   3. Verifies checksum
  //   4. loadstrings and executes
  const runtime = buildRuntimeScript({
    encoded,
    buildId,
    seed: ctx.seed,
    flags,
    obfuscatedSourceLength: obfuscatedSource.length,
  });

  return runtime;
}

function buildRuntimeScript({ encoded, buildId, seed, flags, obfuscatedSourceLength }) {
  // The runtime uses a local environment so the payload doesn't pollute _G.
  // The decoder is derived from the RUNTIME_SOURCE constant (in vm_runtime.js)
  // which contains the full executable logic. We inject the encoded data as
  // local assignments.

  const payloadAsLuau = toLuauStringLiteral(encoded);
  const idAsLuau = JSON.stringify(buildId);
  const seedHex = '0x' + (seed >>> 0).toString(16);
  const expectedLen = obfuscatedSourceLength;

  // Template — RUNTIME_SOURCE is a Luau template with {PAYLOAD} {BUILD_ID}
  // {SEED} {EXPECTED_LEN} placeholders that we substitute.
  let runtime = RUNTIME_SOURCE;
  runtime = runtime.replace('{{PAYLOAD}}', payloadAsLuau);
  runtime = runtime.replace('{{BUILD_ID}}', idAsLuau);
  runtime = runtime.replace('{{SEED}}', seedHex);
  runtime = runtime.replace('{{EXPECTED_LEN}}', String(expectedLen));

  // Optionally embed an anti-leak watermark comment at the very top
  if (flags.watermark) {
    runtime = `--[BISHOP-OBF-${buildId}]--\n` + runtime;
  }

  return runtime;
}

function computeBuildId(source, seed) {
  // Deterministic build ID: hash(source + seed) → short hex string.
  // Used for leak tracing — the ID is embedded in output and can identify
  // which build leaked.
  const raw = source + '|' + (seed >>> 0);
  const h1 = hashString(raw, 0x811c9dc5);
  const h2 = hashString(raw + '|b', 0x1000193);
  const h3 = hashString(raw + '|c', 0x9e3779b9);
  return ((h1 >>> 0).toString(16).padStart(8, '0') +
          (h2 >>> 0).toString(16).padStart(8, '0') +
          (h3 >>> 0).toString(16).padStart(8, '0')).toUpperCase();
}

function toLuauStringLiteral(s) {
  // Escape a JS string into a Luau double-quoted string literal.
  // Uses \xNN escapes for non-printable and quote characters.
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20 || c > 0x7e) out += '\\' + c.toString(10).padStart(3, '0');
    else out += s[i];
  }
  out += '"';
  return out;
}

// ============================================================================
// PASS RUNNER — unified interface for AST passes and source passes
// ============================================================================

// The pass modules are imported lazily via dynamic import, but since
// runPipeline is synchronous and dynamic import is async, we need a
// preloaded registry. The passes/_registry.js module does the static
// imports at module-evaluation time, and runPass dispatches to them.

// (The registry is imported at the top of this file. Its runPass function
//  handles both AST and source passes based on the pass object's `phase`.)
