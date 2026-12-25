// src/passes/macro.js
//
// Luraph-style macro expansion. Runs pre-parse on the source string.
//
// Supported macros (LPH_ prefix, matching Luraph's macro system):
//
//   LPH_OBFUSCATED          -> true during obfuscation, branch folded
//   LPH_NO_VIRTUALIZE(fn)   -> fn passed through untouched (no control flow,
//                              no number obfuscation, no string encryption
//                              inside that function body)
//   LPH_JIT(fn)             -> fn marked for aggressive optimization
//   LPH_JIT_MAX(fn)         -> same, stronger
//   LPH_ENCSTR(value)       -> value force-encrypted via string pass
//   LPH_ENCNUM(value)       -> value force-obfuscated via number pass
//   LPH_CRASH()             -> replaced with an error call that trips
//                              anti-tamper
//   LPH_LINE                -> current source line number (compile-time)
//
// Expansion is textual at the macro-call boundary. The resulting AST
// is then processed by the remaining passes. Functions wrapped in
// LPH_NO_VIRTUALIZE are tagged on the AST so control_flow / number_obfuscate
// / string_encrypt / opaque_predicates / dead_code skip them.
//
// Shims: if the source contains `if not LPH_OBFUSCATED then` blocks that
// define local shims, those blocks are stripped before expansion. This
// mirrors Luraph's behavior — macro definitions are compile-time only.

export function macro(source, ctx) {
  if (!ctx.flags?.macro) return source;

  let src = source;

  // ---- 1. Strip shim blocks ----
  // Luraph recommends:
  //   if not LPH_OBFUSCATED then
  //     LPH_ENCSTR = function(v) return v end
  //     ...
  //   end
  // These are compile-time only. Strip them wholesale.
  src = stripShimBlocks(src);

  // ---- 2. LPH_OBFUSCATED -> true ----
  // Value macro. Replace standalone token occurrences.
  // Must not touch identifiers that merely contain the substring.
  src = replaceToken(src, 'LPH_OBFUSCATED', 'true');

  // ---- 3. LPH_LINE -> line number ----
  // Per-line: replace LPH_LINE with the line number it appears on.
  src = replaceLineMacro(src);

  // ---- 4. LPH_CRASH() -> integrity error ----
  // Replace calls with an error that looks like a tamper detection.
  src = replaceCrash(src);

  // ---- 5. LPH_NO_VIRTUALIZE(fn) -> fn ----
  // Strip the wrapper, tag the inner function with a marker comment
  // the AST passes recognize.
  src = unwrapNoVirtualize(src);

  // ---- 6. LPH_JIT(fn) / LPH_JIT_MAX(fn) -> fn ----
  src = unwrapJit(src);

  // ---- 7. LPH_ENCSTR(value) -> value ----
  // String pass will pick these up because the value is a string literal.
  // We just strip the wrapper.
  src = unwrapEncStr(src);

  // ---- 8. LPH_ENCNUM(value) -> value ----
  src = unwrapEncNum(src);

  return src;
}

// ---------------------------------------------------------------------------
// SHIM STRIPPING
// ---------------------------------------------------------------------------

function stripShimBlocks(src) {
  // Match `if not LPH_OBFUSCATED then ... end` blocks.
  // Non-greedy, balanced enough for typical shim blocks.
  const re = /if\s+not\s+LPH_OBFUSCATED\s+then\b[\s\S]*?\bend\b/g;
  return src.replace(re, '');
}

// ---------------------------------------------------------------------------
// TOKEN REPLACEMENT
// ---------------------------------------------------------------------------

function replaceToken(src, token, replacement) {
  // Replace whole-word occurrences only.
  // \b works because LPH_OBFUSCATED starts/ends with word chars.
  const re = new RegExp('\\b' + token + '\\b', 'g');
  return src.replace(re, replacement);
}

function replaceLineMacro(src) {
  const lines = src.split('\n');
  const out = lines.map((line, i) => {
    // Replace whole-word LPH_LINE with line number (1-indexed)
    return line.replace(/\bLPH_LINE\b/g, String(i + 1));
  });
  return out.join('\n');
}

function replaceCrash(src) {
  // LPH_CRASH() -> error("integrity")
  // Matches LPH_CRASH followed by optional whitespace and ()
  const re = /\bLPH_CRASH\s*\(\s*\)/g;
  return src.replace(re, 'error("integrity")');
}

// ---------------------------------------------------------------------------
// WRAPPER UNWRAPPING
// ---------------------------------------------------------------------------

function unwrapNoVirtualize(src) {
  // LPH_NO_VIRTUALIZE(fn) -> fn
  // LPH_NO_VIRTUALIZE(function() ... end) -> function() ... end
  // LPH_NO_VIRTUALIZE(function() ... end)() -> function() ... end()
  //
  // We strip the wrapper and insert a marker comment before the function
  // so AST passes can detect "do not transform this function".
  return unwrapCallMacro(src, 'LPH_NO_VIRTUALIZE', '__BISHOP_NOVIRTUALIZE__');
}

function unwrapJit(src) {
  let out = unwrapCallMacro(src, 'LPH_JIT_MAX', '__BISHOP_JIT__');
  out = unwrapCallMacro(out, 'LPH_JIT', '__BISHOP_JIT__');
  return out;
}

function unwrapEncStr(src) {
  // LPH_ENCSTR("str") -> "str"
  // LPH_ENCSTR("str", key, runtime) -> "str"
  // The extra args are dropped — our string pass handles encryption.
  return unwrapCallMacro(src, 'LPH_ENCSTR', null);
}

function unwrapEncNum(src) {
  return unwrapCallMacro(src, 'LPH_ENCNUM', null);
}

// ---------------------------------------------------------------------------
// GENERIC CALL-MACRO UNWRAPPER
// ---------------------------------------------------------------------------

function unwrapCallMacro(src, name, marker) {
  // Find `name(` and locate the matching `)`.
  // Replace `name(inner)` with `inner` (plus marker comment if requested).
  //
  // Handles nested parens and string literals crudely — good enough for
  // typical macro usage where the argument is a single expression.
  const re = new RegExp('\\b' + name + '\\s*\\(', 'g');
  let out = '';
  let lastIndex = 0;
  let m;

  while ((m = re.exec(src)) !== null) {
    const start = m.index;
    const openParen = m.index + m[0].length - 1;
    const closeParen = findMatchingParen(src, openParen);
    if (closeParen === -1) continue; // malformed — skip

    const inner = src.slice(openParen + 1, closeParen);
    const replacement = marker
      ? `${marker}\n${inner}`
      : inner;

    out += src.slice(lastIndex, start) + replacement;
    lastIndex = closeParen + 1;
    re.lastIndex = closeParen + 1;
  }

  out += src.slice(lastIndex);
  return out;
}

function findMatchingParen(src, openIndex) {
  let depth = 0;
  let inString = false;
  let stringChar = '';
  let i = openIndex;

  while (i < src.length) {
    const c = src[i];

    if (inString) {
      if (c === '\\') { i += 2; continue; }
      if (c === stringChar) inString = false;
      i++;
      continue;
    }

    if (c === '"' || c === "'") {
      inString = true;
      stringChar = c;
      i++;
      continue;
    }

    // Skip line comments
    if (c === '-' && src[i + 1] === '-') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }

    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }

    i++;
  }

  return -1;
}
