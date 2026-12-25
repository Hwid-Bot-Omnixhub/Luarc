// src/obfuscator.js — Bishop Luau Obfuscator pipeline orchestrator
//
// Pipeline:
//   source
//     ├─ 1. macro expansion         (string, pre-parse)
//     ├─ 2. lex + parse             → AST
//     ├─ 3. AST passes              (identifier_mangle, control_flow,
//     │                              opaque_predicates, dead_code,
//     │                              number_obfuscate, string_encrypt,
//     │                              decoy_blocks)
//     ├─ 4. emit                    → obfuscated Luau source
//     ├─ 5. source wrappers         (anti_tamper, anti_hook, anti_timing,
//     │                              watermark)
//     ├─ 6. encode + runtime wrap   → final Luau script
//   final

import { parse } from './parser.js';
import { emitChunk } from './emitter.js';
import { RUNTIME_SOURCE } from './vm_runtime.js';
import { mulberry32, hashString, encodePayload } from './util.js';
import { PRESETS, resolveFlags } from './presets.js';
import {
  identifierMangle,
  controlFlow,
  opaquePredicates,
  deadCode,
  numberObfuscate,
  stringEncrypt,
  decoyBlocks,
  antiTamper,
  antiHook,
  antiTiming,
  watermark,
} from './passed/index.js';

// ============================================================================
// PASS REGISTRY — order matters
// ============================================================================

const AST_PASSES = [
  { name: 'identifier_mangle', fn: identifierMangle },
  { name: 'control_flow',      fn: controlFlow },
  { name: 'opaque_predicates', fn: opaquePredicates },
  { name: 'dead_code',         fn: deadCode },
  { name: 'number_obfuscate',  fn: numberObfuscate },
  { name: 'string_encrypt',    fn: stringEncrypt },
  { name: 'decoy_blocks',      fn: decoyBlocks },
];

const SOURCE_PASSES = [
  { name: 'anti_tamper', fn: antiTamper },
  { name: 'anti_hook',   fn: antiHook },
  { name: 'anti_timing', fn: antiTiming },
  { name: 'watermark',   fn: watermark },
];

// ============================================================================
// PUBLIC API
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

  const seed = deterministic
    ? (rawSeed >>> 0)
    : (Math.random() * 0xffffffff) >>> 0;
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
      macrosExpanded: 0,
      buildId: '',
      elapsedMs: 0,
    },
  };

  const t0 = performance.now();
  const activeFlags = { ...flags };

  // ---- 1. macro expansion (string-level, pre-parse) ----
  let src = source;
  if (flags.macro) {
    src = expandMacros(src, ctx);
  }

  // ---- 2. parse ----
  let chunk;
  try {
    chunk = parse(src);
  } catch (err) {
    throw new Error(`parse: ${err.message}`);
  }

  // ---- 3. AST passes ----
  for (const pass of AST_PASSES) {
    if (!flags[pass.name]) {
      activeFlags[pass.name] = false;
      continue;
    }
    try {
      const out = pass.fn(chunk, ctx);
      if (out) chunk = out;
      activeFlags[pass.name] = true;
    } catch (err) {
      console.warn(`[obfuscator] pass "${pass.name}" failed: ${err.message}`);
      activeFlags[pass.name] = false;
    }
  }

  // ---- 4. emit ----
  let obfuscated;
  try {
    obfuscated = emitChunk(chunk);
  } catch (err) {
    throw new Error(`emit: ${err.message}`);
  }

  // ---- 5. source wrappers ----
  for (const pass of SOURCE_PASSES) {
    if (!flags[pass.name]) {
      activeFlags[pass.name] = false;
      continue;
    }
    try {
      obfuscated = pass.fn(obfuscated, ctx);
      activeFlags[pass.name] = true;
    } catch (err) {
      console.warn(`[obfuscator] protection "${pass.name}" failed: ${err.message}`);
      activeFlags[pass.name] = false;
    }
  }

  // ---- 6. encode + runtime wrap ----
  const buildId = computeBuildId(obfuscated, ctx.seed);
  ctx.stats.buildId = buildId;

  const finalCode = buildRuntime({
    payload: obfuscated,
    buildId,
    seed: ctx.seed,
    flags,
    ctx,
  });

  // ---- 7. finalize ----
  ctx.stats.elapsedMs = Math.round(performance.now() - t0);

  return {
    code: finalCode,
    activeFlags,
    stats: ctx.stats,
    seed: ctx.seed,
  };
}

// ============================================================================
// MACRO EXPANSION — string-level, pre-parse
// ============================================================================

function expandMacros(src, ctx) {
  const re = /--\[\[\s*@macro\s+([A-Za-z_][A-Za-z0-9_]*)\s*=?\s*([^\]]*?)\]\]/g;

  const macros = new Map();
  let m;
  while ((m = re.exec(src)) !== null) {
    macros.set(m[1], m[2].trim());
  }
  if (macros.size === 0) return src;

  let out = src.replace(re, '');

  for (const [name, value] of macros) {
    const token = `__${name}__`;
    out = out.split(token).join(value);
  }

  ctx.stats.macrosExpanded = macros.size;
  return out;
}

// ============================================================================
// RUNTIME WRAPPER
// ============================================================================

function buildRuntime({ payload, buildId, seed, flags, ctx }) {
  const encoded = encodePayload(payload, seed, buildId);

  const payloadLiteral = toLuauStringLiteral(encoded);
  const buildIdLiteral = JSON.stringify(buildId);
  const seedHex = '0x' + (seed >>> 0).toString(16);
  const expectedLen = payload.length;

  let runtime = RUNTIME_SOURCE;
  runtime = runtime.replace('{{PAYLOAD}}', payloadLiteral);
  runtime = runtime.replace('{{BUILD_ID}}', buildIdLiteral);
  runtime = runtime.replace('{{SEED}}', seedHex);
  runtime = runtime.replace('{{EXPECTED_LEN}}', String(expectedLen));

  if (flags.watermark) {
    runtime = `--[BISHOP-OBF-${buildId}]--\n` + runtime;
  }

  return runtime;
}

function computeBuildId(source, seed) {
  const raw = source + '|' + (seed >>> 0);
  const a = hashString(raw, 0x811c9dc5);
  const b = hashString(raw + '|b', 0x1000193);
  const c = hashString(raw + '|c', 0x9e3779b9);
  return (
    (a >>> 0).toString(16).padStart(8, '0') +
    (b >>> 0).toString(16).padStart(8, '0') +
    (c >>> 0).toString(16).padStart(8, '0')
  ).toUpperCase();
}

function toLuauStringLiteral(s) {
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
// DEBUG / INSPECTION
// ============================================================================

export function describePipeline() {
  return {
    astPasses: AST_PASSES.map((p) => p.name),
    sourcePasses: SOURCE_PASSES.map((p) => p.name),
    presets: Object.keys(PRESETS),
  };
}

export function activePassNames(flags) {
  const out = [];
  for (const p of AST_PASSES) if (flags[p.name]) out.push(p.name);
  for (const p of SOURCE_PASSES) if (flags[p.name]) out.push(p.name);
  if (flags.macro) out.unshift('macro');
  return out;
}
