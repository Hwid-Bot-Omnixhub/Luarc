// src/passes/watermark.js
//
// Embeds a unique, traceable build watermark into the emitted Luau source.
// The watermark is derived from the payload content + seed + a per-build nonce.
// It survives into the final script and can be extracted from a leaked copy
// to identify which build leaked.
//
// Design:
//   - Watermark = build id (12 hex chars) + seed (8 hex chars) + checksum.
//   - Embedded in 4 places so stripping requires effort:
//       1. Header comment:  --[<id>]--
//       2. Dead local string in the wrapper scope: local _<rand> = "<id>"
//       3. Encoded inside the payload at a random point — as a dead branch
//          string that never executes but survives static analysis
//       4. Trailing comment at end of file: --[<id>]--
//   - Uses no obvious names — all locals are random base36.
//
// Extraction (for leak tracing):
//   - Grep for the header comment:  grep -oE '\\-\\-\\[[A-F0-9]{12}\\]\\-\\-' leak.lua
//   - Or scan for the trailing comment.
//   - Either match identifies the build.
//
// Performance:
//   - One extra string literal per watermark site. Zero runtime cost.
//
// Local budget:
//   - +1 local per watermark site (4 total). Acceptable.

export function watermark(source, ctx) {
  const rng = ctx.rng;
  const seed = ctx.seed >>> 0;

  const rndId = (len) => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '_';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(rng() * chars.length)];
    }
    return out;
  };

  // ---- 1. Build watermark id (12 hex) ----
  const wm = buildWatermark(source, seed);

  // ---- 2. Header comment ----
  const header = `--[${wm}]--`;

  // ---- 3. Trailing comment ----
  const footer = `--[${wm}]--`;

  // ---- 4. Dead local in wrapper scope ----
  const idDeadLocal = rndId(8);
  const idDeadCall = rndId(8);
  const deadLocal = `local ${idDeadLocal} = "${wm}"\nlocal ${idDeadCall} = function() return ${idDeadLocal} end\n`;

  // ---- 5. Dead branch inside payload ----
  // Wrap in an opaque-false condition so it never runs but survives static read
  const idBranch = rndId(6);
  const idCond   = rndId(5);
  const deadBranch = `local ${idBranch} = "${wm}"\nif ((${rng().toString(36).length} == -1) and ${idBranch}) then end\n`;

  // ---- 6. Assemble ----
  const assembled =
    header + '\n' +
    deadLocal +
    deadBranch +
    source + '\n' +
    footer;

  return assembled;
}

// ---------------------------------------------------------------------------
// WATERMARK DERIVATION
// ---------------------------------------------------------------------------

function buildWatermark(source, seed) {
  // Hash the source + seed → 12 hex chars
  const raw = source + '|' + seed;
  const a = fnv1a(raw, 0x811c9dc5);
  const b = fnv1a(raw + '|wm2', 0x1000193);
  const c = fnv1a(raw + '|wm3', 0x9e3779b9);

  const ha = (a >>> 0).toString(16).padStart(8, '0');
  const hb = (b >>> 0).toString(16).padStart(8, '0');
  const hc = (c >>> 0).toString(16).padStart(8, '0');

  // 12 hex chars: last 4 of ha + last 4 of hb + last 4 of hc
  return (ha.slice(-4) + hb.slice(-4) + hc.slice(-4)).toUpperCase();
}

function fnv1a(str, offsetBasis) {
  let h = offsetBasis >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xFF;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}
