// src/passes/anti_tamper.js
//
// Wraps the emitted Luau source in a runtime checksum verifier. The verifier
// computes a hash of the source and compares against an embedded expected
// hash. If a tamper (edit, patch, re-string) breaks the hash, the script
// aborts silently (or corrupts itself).
//
// Structure:
//
//   -- wrapper begins
//   local _E = <expected-hash>
//   local _P = "<payload>"
//   local _H = 0
//   for i = 1, #_P do
//     _H = (bit32.bxor(_H * 31, string.byte(_P, i))) % 0x100000000
//   end
//   if _H ~= _E then
//     return
//   end
//   loadstring(_P)()
//   -- wrapper ends
//
// The wrapper is the *outermost* layer — it must run before the payload.
// If the payload (the obfuscated Luau source) has been modified, the hash
// changes and the wrapper refuses to execute.
//
// Performance:
//   - One-time hash computation at load: O(n) where n = payload length.
//   - For a 50KB payload, ~5-15ms. Acceptable for a one-time load.
//
// Failure mode:
//   - Silent return (no error, no output). A patched script does nothing.
//   - Configurable via ctx.flags.antiTamperMode:
//       "return" — silent exit (default)
//       "error"  — raises an error
//       "corrupt"— overwrites a local garbage value that breaks later logic

export function antiTamper(source, ctx) {
  const mode = ctx.flags.antiTamperMode || 'return';

  // Compute the expected hash — same algorithm the runtime uses
  const expectedHash = computeHash(source);

  // Escape the payload into a Luau string literal (using \NNN for non-printable)
  const payloadLiteral = toLuauString(source);

  // Build the verifier
  const lines = [];
  lines.push(`local __E = ${expectedHash}`);
  lines.push(`local __P = ${payloadLiteral}`);

  if (mode === 'error') {
    lines.push('local __H = 0');
    lines.push('for i = 1, #__P do');
    lines.push('  __H = bit32.bxor(__H * 31, string.byte(__P, i)) % 0x100000000');
    lines.push('end');
    lines.push('if __H ~= __E then error("integrity") end');
  } else if (mode === 'corrupt') {
    lines.push('local __H = 0');
    lines.push('for i = 1, #__P do');
    lines.push('  __H = bit32.bxor(__H * 31, string.byte(__P, i)) % 0x100000000');
    lines.push('end');
    lines.push('local __C = (__H == __E) and __P or "error(\'integrity\')"');
    lines.push('loadstring(__C)()');
    // Note: cannot use `return` cleanly inside a corrupt path when the payload
    // is returned via loadstring — this path assumes the payload is an
    // executable script, not a chunk returned to caller.
    return lines.join('\n');
  } else {
    // default: return
    lines.push('local __H = 0');
    lines.push('for i = 1, #__P do');
    lines.push('  __H = bit32.bxor(__H * 31, string.byte(__P, i)) % 0x100000000');
    lines.push('end');
    lines.push('if __H ~= __E then return end');
  }

  lines.push('loadstring(__P)()');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// HASH — must match exactly on JS and Luau sides
// ---------------------------------------------------------------------------

function computeHash(str) {
  // Rolling XOR-multiply hash. The exact algorithm must be replicated on
  // the Luau side (see below). Same char-code access on both sides.
  //
  // Algorithm:
  //   h = 0
  //   for each byte b in string:
  //     h = (h * 31) XOR b
  //     h = h mod 2^32
  //   return h
  //
  // Note: the Luau string is UTF-8 — the JS source string is Unicode code
  // units. We need to operate on the same byte sequence on both sides.
  // Since the payload is expected to be ASCII (obfuscated Luau source),
  // string.byte in Luau matches charCodeAt in JS for ASCII. If the payload
  // contains non-ASCII, the hashes diverge. To be safe, we operate on
  // UTF-8 bytes on the JS side.

  const bytes = utf8Bytes(str);
  let h = 0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h * 31) ^ bytes[i]) >>> 0;
  }
  return h;
}

function utf8Bytes(str) {
  const enc = new TextEncoder();
  return Array.from(enc.encode(str));
}

// ---------------------------------------------------------------------------
// LUAU STRING ESCAPING
// ---------------------------------------------------------------------------

function toLuauString(str) {
  // Escape into a Luau double-quoted string literal using \NNN decimal
  // escapes for anything outside safe printable ASCII.
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20 || c > 0x7e) {
      // Encode as UTF-8 byte sequence, each byte decimal-escaped
      const bytes = utf8Bytes(str[i]);
      for (const b of bytes) {
        out += '\\' + b.toString(10).padStart(3, '0');
      }
    } else {
      out += str[i];
    }
  }
  out += '"';
  return out;
}
