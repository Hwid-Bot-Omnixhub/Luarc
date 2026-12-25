// src/passes/string_encrypt.js
//
// Replaces every string literal with a call to a memoized runtime decoder.
//
// Encoding:
//   - UTF-8 bytes of the string
//   - XOR with a per-string key + per-string prime (position-dependent)
//   - Split each byte into two 4-bit nibbles
//   - Map each nibble through a 16-symbol alphabet: @#$_[]{}|=<>~!?*
//   - Result is a dense symbol soup with zero hex literals
//
// Preamble:
//   - A single closure that holds the encoded tables and decoder
//   - The chunk's top level gets exactly ONE new local: __B_GET
//   - A memoization cache means each string is decoded at most once
//   - Junk code (symbol strings, arithmetic, tables) is injected inside
//     a `do ... end` block within the closure, capped at 50KB
//
// Local budget:
//   - Chunk: +1 local (__B_GET)
//   - Closure: ~10 locals, independent 200-local budget
//   - Junk: ~1 local (_J), freed after the do-block
//
// Performance:
//   - Decode is O(n) per string, memoized in _C
//   - Runtime hot paths hit the cache: one table lookup, one function call
//   - Junk executes once at load time inside the closure, then GC'd

import {
  walk,
  transform,
  Call,
  Ident,
  Number as NumNode,
} from '../ast.js';
import { parse } from '../parser.js';

const DECODER_NAME = '__B_GET';
const ALPHABET = '@#$_[]{}|=<>~!?*';
const MAX_JUNK_BYTES = 50_000;

const PRIMES = [
  7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67,
  71, 73, 79, 83, 89, 97, 101, 103, 107, 109, 113, 127, 131, 137,
];

const SYMBOL_POOL = '@#$_[]{}|=<>~!?*+-.,:;^%&/';

export function stringEncrypt(chunk, ctx) {
  const { rng } = ctx;

  // ---- 1. Collect unique string values ----
  const unique = new Set();
  walk(chunk, (n) => {
    if (n.type === 'String') unique.add(n.value);
  });
  if (unique.size === 0) return chunk;

  // ---- 2. Shuffle order ----
  const values = Array.from(unique);
  shuffleInPlace(values, rng);

  // ---- 3. Build entries ----
  const map = new Map();
  const entries = [];
  for (let i = 0; i < values.length; i++) {
    const id = i + 1;
    const value = values[i];
    map.set(value, id);
    entries.push({
      id,
      key: rngByte(rng),
      prime: pickPrime(rng),
      value,
    });
  }

  // ---- 4. Rewrite every String node ----
  const newChunk = transform(chunk, (n) => {
    if (n.type === 'String') {
      const id = map.get(n.value);
      return Call(Ident(DECODER_NAME), [NumNode(String(id))]);
    }
    return undefined;
  });

  // ---- 5. Build preamble ----
  const sourceLenEstimate = estimateSourceSize(chunk);
  const junkBudget = Math.min(MAX_JUNK_BYTES, Math.max(2_000, sourceLenEstimate * 2));

  const preambleSrc = buildPreamble(entries, rng, junkBudget);
  let preambleChunk;
  try {
    preambleChunk = parse(preambleSrc);
  } catch (err) {
    console.warn(`[string_encrypt] preamble parse failed: ${err.message}`);
    return chunk;
  }

  newChunk.body.unshift(...preambleChunk.body);

  ctx.stats.stringsEncoded = entries.length;
  ctx.stats.junkBytes = junkBudget;
  return newChunk;
}

// ---------------------------------------------------------------------------
// ENCODING
// ---------------------------------------------------------------------------

function utf8Bytes(s) {
  const enc = new TextEncoder();
  return Array.from(enc.encode(s));
}

function encodeString(s, key, prime) {
  const bytes = utf8Bytes(s);
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const k = (key + i * prime) & 0xFF;
    const xored = bytes[i] ^ k;
    const hi = (xored >> 4) & 0x0F;
    const lo = xored & 0x0F;
    out.push(ALPHABET[hi], ALPHABET[lo]);
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// RANDOM HELPERS
// ---------------------------------------------------------------------------

function rngByte(rng) {
  return Math.floor(rng() * 256) & 0xFF;
}

function pickPrime(rng) {
  return PRIMES[Math.floor(rng() * PRIMES.length)] & 0xFF;
}

function randInt(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function randomSymbols(rng, min, max, pool) {
  const n = randInt(rng, min, max);
  let out = '';
  for (let i = 0; i < n; i++) {
    out += pool[Math.floor(rng() * pool.length)];
  }
  return out;
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ---------------------------------------------------------------------------
// PREAMBLE
// ---------------------------------------------------------------------------

function buildPreamble(entries, rng, junkBudget) {
  const lines = [];
  const push = (s) => lines.push(s);

  push(`local ${DECODER_NAME} = (function()`);

  // Encoded flat arrays
  push('local _K = { ' + entries.map((e) => e.key).join(', ') + ' }');
  push('local _P = { ' + entries.map((e) => e.prime).join(', ') + ' }');
  push('local _S = {');
  for (const e of entries) {
    const encoded = encodeString(e.value, e.key, e.prime);
    push('  "' + encoded + '",');
  }
  push('}');

  push('local _C = {}');
  push(`local _A = "${ALPHABET}"`);
  push('local _R = {}');
  push('for i = 1, #_A do _R[string.byte(_A, i)] = i - 1 end');
  push('local _X = (bit32 and bit32.bxor) or function(x, y)');
  push('  local r, p = 0, 1');
  push('  while x > 0 or y > 0 do');
  push('    local x1, y1 = x % 2, y % 2');
  push('    if x1 ~= y1 then r = r + p end');
  push('    x = (x - x1) / 2');
  push('    y = (y - y1) / 2');
  push('    p = p * 2');
  push('  end');
  push('  return r');
  push('end');

  // Junk block — its locals are freed when the do-block exits
  if (junkBudget > 0) {
    push('do');
    push(generateJunkCode(rng, junkBudget));
    push('end');
  }

  // Decoder + memoization
  push('return function(id)');
  push('  local v = _C[id]');
  push('  if v then return v end');
  push('  local k, p, s = _K[id], _P[id], _S[id]');
  push('  local n = #s');
  push('  local out = {}');
  push('  local idx = 1');
  push('  for i = 1, n, 2 do');
  push('    local hi = _R[string.byte(s, i)]');
  push('    local lo = _R[string.byte(s, i + 1)]');
  push('    out[idx] = string.char(_X(hi * 16 + lo, (k + (idx - 1) * p) % 256))');
  push('    idx = idx + 1');
  push('  end');
  push('  local r = table.concat(out)');
  push('  _C[id] = r');
  push('  return r');
  push('end');
  push('end)()');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// JUNK CODE GENERATION
// ---------------------------------------------------------------------------

function generateJunkCode(rng, budgetBytes) {
  const out = ['local _J = {}'];
  let size = out[0].length;
  let i = 1;

  while (size < budgetBytes - 200) {
    const kind = Math.floor(rng() * 4);
    let line;
    switch (kind) {
      case 0:
        line = `_J[${i}] = "${randomSymbols(rng, 8, 40, SYMBOL_POOL)}"`;
        break;
      case 1:
        line = `_J[${i}] = (${randInt(rng, 1, 999)} * ${randInt(rng, 1, 999)} + ${randInt(rng, 1, 999)}) % ${randInt(rng, 2, 251)}`;
        break;
      case 2:
        line = `_J[${i}] = { ${randInt(rng, 1, 99)}, ${randInt(rng, 1, 99)}, ${randInt(rng, 1, 99)} }`;
        break;
      case 3:
        line = `_J[${i}] = #"${randomSymbols(rng, 4, 20, SYMBOL_POOL)}"`;
        break;
    }
    if (size + line.length + 1 > budgetBytes) break;
    out.push(line);
    size += line.length + 1;
    i++;
  }

  out.push('_J = nil');
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// SOURCE SIZE ESTIMATE
// ---------------------------------------------------------------------------

function estimateSourceSize(chunk) {
  // Rough estimate: count every string value length plus a per-node overhead.
  let total = 0;
  walk(chunk, (n) => {
    if (n.type === 'String') total += (n.value.length || 0) + 8;
    else total += 4;
  });
  return total;
}
