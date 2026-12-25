// src/passed/index.js — barrel re-export for all passes
//
// obfuscator.js imports every pass from this module. Any pass listed here
// must exist as a file in src/passed/. If you haven't created a specific
// pass file yet, comment out its line below AND remove its corresponding
// entry from obfuscator.js's import list and AST_PASSES / SOURCE_PASSES.

export { identifierMangle } from './identifier_mangle.js';
export { controlFlow }      from './control_flow.js';
export { opaquePredicates } from './opaque_predicates.js';
export { deadCode }         from './dead_code.js';
export { numberObfuscate }  from './number_obfuscate.js';
export { stringEncrypt }    from './string_encrypt.js';
export { decoyBlocks }      from './decoy_blocks.js';
export { antiTamper }       from './anti_tamper.js';
export { antiHook }         from './anti_hook.js';
export { antiTiming }       from './anti_timing.js';
export { watermark }        from './watermark.js';
export { macro }            from './macro.js';
