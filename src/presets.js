// src/presets.js — protection presets and flag resolution
//
// Presets are used as defaults when the user picks "light" / "medium" / "maximum".
// Individual flags can still be overridden via the UI checkboxes — resolveFlags
// merges the preset defaults with per-flag user overrides.
//
// Keys MUST match the pass names in obfuscator.js so resolveFlags can merge
// cleanly:
//   AST passes: identifier_mangle, control_flow, opaque_predicates,
//               dead_code, number_obfuscate, string_encrypt, decoy_blocks
//   Source passes: anti_tamper, anti_hook, anti_timing, watermark
//   Pre-parse: macro

export const PRESETS = {
  light: {
    macro: true,
    identifier_mangle: true,
    control_flow: false,
    opaque_predicates: false,
    dead_code: false,
    number_obfuscate: true,
    string_encrypt: true,
    decoy_blocks: false,
    anti_tamper: false,
    anti_hook: false,
    anti_timing: false,
    watermark: true,
  },

  medium: {
    macro: true,
    identifier_mangle: true,
    control_flow: true,
    opaque_predicates: true,
    dead_code: true,
    number_obfuscate: true,
    string_encrypt: true,
    decoy_blocks: false,
    anti_tamper: true,
    anti_hook: false,
    anti_timing: false,
    watermark: true,
  },

  maximum: {
    macro: true,
    identifier_mangle: true,
    control_flow: true,
    opaque_predicates: true,
    dead_code: true,
    number_obfuscate: true,
    string_encrypt: true,
    decoy_blocks: true,
    anti_tamper: true,
    anti_hook: true,
    anti_timing: true,
    watermark: true,
  },
};

// Per-pass tuning knobs. These are not toggled by preset — they shape how
// aggressive each pass is when enabled. Read via ctx.flags.<name>.
export const PASS_TUNING = {
  opaqueDensity: 3,        // wrap every Nth eligible statement
  deadCodeBudget: 8192,    // max bytes of dead code to inject
  antiTamperMode: 'return',
  antiHookMode: 'silent',
  antiTimingMode: 'silent',
};

// Merge preset defaults with user overrides + tuning knobs.
// Precedence: user override > preset default > tuning default.
export function resolveFlags(presetFlags = {}, userFlags = {}) {
  const out = { ...PASS_TUNING };

  for (const key of Object.keys(presetFlags)) {
    out[key] = !!presetFlags[key];
  }

  for (const key of Object.keys(userFlags)) {
    if (userFlags[key] !== undefined) {
      out[key] = userFlags[key];
    }
  }

  // Ensure all AST/source pass keys exist as booleans so obfuscator.js's
  // `if (!flags[pass.name])` checks behave predictably even when a caller
  // passes a partial flags object.
  const passNames = [
    'macro',
    'identifier_mangle',
    'control_flow',
    'opaque_predicates',
    'dead_code',
    'number_obfuscate',
    'string_encrypt',
    'decoy_blocks',
    'anti_tamper',
    'anti_hook',
    'anti_timing',
    'watermark',
  ];

  for (const name of passNames) {
    if (out[name] === undefined) out[name] = false;
  }

  return out;
}
