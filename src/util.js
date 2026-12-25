// src/util.js — hashing, seeded PRNG, payload encoding, misc helpers
//
// Exports used by obfuscator.js:
//   mulberry32(seed)               → deterministic PRNG function
//   seedFromString(str)            → uint32 seed from any string
//   hashString(str, offsetBasis)   → FNV-1a style hash
//   encodePayload(source, seed, buildId) → encoded string matching vm_runtime.js
//
// The encodePayload algorithm MUST mirror vm_runtime.js's decode loop:
//   - Fold build id into 32-bit key
//   - XOR each byte with rolling key, update key with lshift/rshift
//   - Emit as decimal-escaped byte string (no hex)

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFromString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xFF;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function hashString(str, offsetBasis = 0x811c9dc5) {
  let h = offsetBasis >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xFF;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// PAYLOAD ENCODING — must match vm_runtime.js exactly
// ---------------------------------------------------------------------------

export function encodePayload(source, seed, buildId) {
  const bytes = utf8Bytes(source);

  // Step 1 — fold build id into a 32-bit key (same as runtime)
  let key = ((seed >>> 0) ^ 0x9e3779b9) >>> 0;
  for (let j = 0; j < buildId.length; j++) {
    const b = buildId.charCodeAt(j) & 0xFF;
    key = Math.imul(key, 31) >>> 0;
    key = (key + b) >>> 0;
    key = (key ^ 0x85ebca6b) >>> 0;
  }

  // Step 2 — rolling encode
  let h = key;
  const out = new Array(bytes.length);
  for (let j = 0; j < bytes.length; j++) {
    const b = bytes[j];
    // Luau: _h = _bxor(_h, _b); _h = (lshift(_h,13) + rshift(_h,19)) % 2^32
    h = (h ^ b) >>> 0;
    h = (((h << 13) >>> 0) + ((h >>> 19) >>> 0)) >>> 0;
    const kByte = h & 0xFF;
    out[j] = b ^ kByte;
  }

  // Step 3 — escape to decimal-escaped Luau string literal
  return escapeToLuauLiteral(out);
}

function utf8Bytes(str) {
  const enc = new TextEncoder();
  return Array.from(enc.encode(str));
}

function escapeToLuauLiteral(bytes) {
  // Note: this returns the RAW string content (no outer quotes).
  // obfuscator.js's toLuauStringLiteral wraps it in quotes.
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x22) out += '\\"';
    else if (b === 0x5c) out += '\\\\';
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b === 0x09) out += '\\t';
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += '\\' + b.toString(10).padStart(3, '0');
  }
  return out;
}
