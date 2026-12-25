// src/passed/index.js — barrel re-export for all passes
//
// obfuscator.js imports every pass from this module. Any pass listed here
// must exist as a file in src/passed/. If you haven't created a specific
// pass file yet, comment out its line below AND remove its corresponding
// entry from obfuscator.js's import list and AST_PASSES / SOURCE_PASSES.
//
// --- fixes applied here (see chat for the full diagnosis) ---
//
// 1. `macro` was imported from './macro.js', which does not exist on disk —
//    the real file is './macros.js' (plural). That typo alone broke the
//    ENTIRE module graph: every import in this file is static, so one
//    unresolvable path fails the whole barrel, which fails obfuscator.js,
//    which fails main.js, which means no event listeners ever get attached
//    and every button in the UI goes dead with no visible error. Fixed below.
//
// 2. `numberObfuscate` was imported from './number_obfuscate.js', but that
//    file does not export a `numberObfuscate` function at all — it exports
//    `controlFlow`, and its body is a near-duplicate early draft of
//    control_flow.js (flattens function bodies into a state machine), not
//    number obfuscation. Aliasing it would have "fixed" the load error while
//    silently running control-flow flattening twice under two different
//    flag names — wrong, not just mislabeled. Until number_obfuscate.js is
//    rewritten with real logic, a small working implementation is defined
//    inline below so the app loads and the "number obfuscate" flag actually
//    does something correct. Move this into its own file once
//    number_obfuscate.js's stray content is cleaned up.

import { transform, Number as NumNode, BinOp } from '../ast.js';

export { identifierMangle } from './identifier_mangle.js';
export { controlFlow }      from './control_flow.js';
export { opaquePredicates } from './opaque_predicates.js';
export { deadCode }         from './dead_code.js';
export { stringEncrypt }    from './string_encrypt.js';
export { decoyBlocks }      from './decoy_blocks.js';
export { antiTamper }       from './anti_tamper.js';
export { antiHook }         from './anti_hook.js';
export { antiTiming }       from './anti_timing.js';
export { watermark }        from './watermark.js';
export { macro }            from './macros.js';

// ---------------------------------------------------------------------------
// numberObfuscate — TEMPORARY inline implementation (see note #2 above)
//
// Splits base-10 integer literals into an addition of two random operands
// that sum back to the original value, e.g. `42` -> `(17 + 25)`.
// Floats, hex (0x...) and scientific-notation literals are left untouched —
// splitting those safely needs more care than this stopgap covers.
// ---------------------------------------------------------------------------
export function numberObfuscate(chunk, ctx) {
  const { rng } = ctx;
  let count = 0;

  const newChunk = transform(chunk, (n) => {
    if (n.type !== 'Number') return undefined;

    const raw = n.value;
    if (!/^[0-9]+$/.test(raw)) return undefined; // skip floats/hex/sci-notation

    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 2) return undefined;

    const a = Math.floor(rng() * (value - 1)) + 1; // 1 .. value-1
    const b = value - a;

    count++;
    return BinOp('+', NumNode(String(a)), NumNode(String(b)));
  });

  ctx.stats.numbersObfuscated = count;
  return newChunk;
}
