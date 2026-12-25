// src/lexer.js — Luau tokenizer

const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true',
  'until', 'while', 'continue', 'export', 'type', 'typeof',
]);

const OPS_3 = new Set(['...', '//=']);
const OPS_2 = new Set([
  '==', '~=', '<=', '>=', '..', '::', '->', '+=', '-=', '*=', '/=', '%=', '^=',
  '..=', '//',
]);

const PUNCT = new Set(['(', ')', '{', '}', '[', ']', ',', ';', ':', '.', '=', '+', '-', '*', '/', '%', '^', '#']);

export function lex(source) {
  const tokens = [];
  let i = 0;
  const n = source.length;
  let line = 1;
  let col = 1;

  function peek(k = 0) { return source[i + k]; }
  function advance() {
    const c = source[i++];
    if (c === '\n') { line++; col = 1; } else { col++; }
    return c;
  }
  function push(type, value, startLine, startCol) {
    tokens.push({ type, value, line: startLine, col: startCol });
  }

  // Try to read a long bracket [[ or [=[. Returns null if not one.
  function tryLongBracket() {
    if (peek() !== '[') return null;
    let j = i + 1;
    let eq = 0;
    while (source[j] === '=') { eq++; j++; }
    if (source[j] !== '[') return null;
    // it's a long bracket
    const open = source.slice(i, j + 1);
    i = j + 1;
    col += open.length;
    return eq;
  }

  function readLongString(eq, startLine, startCol, isComment) {
    const close = ']' + '='.repeat(eq) + ']';
    let content = '';
    while (i < n) {
      if (source.startsWith(close, i)) {
        i += close.length;
        col += close.length;
        return content;
      }
      content += advance();
    }
    throw new Error(`Unterminated long ${isComment ? 'comment' : 'string'} at ${startLine}:${startCol}`);
  }

  function readString(quote, startLine, startCol) {
    let out = '';
    advance(); // opening quote
    while (i < n) {
      const c = peek();
      if (c === quote) { advance(); return out; }
      if (c === '\\') {
        advance();
        const esc = advance();
        switch (esc) {
          case 'n': out += '\n'; break;
          case 't': out += '\t'; break;
          case 'r': out += '\r'; break;
          case '\\': out += '\\'; break;
          case '"': out += '"'; break;
          case "'": out += "'"; break;
          case 'a': out += '\x07'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'v': out += '\v'; break;
          case 'x': {
            const hex = source.slice(i, i + 2);
            i += 2; col += 2;
            out += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          case 'u': {
            if (peek() === '{') {
              advance();
              let hex = '';
              while (peek() !== '}' && i < n) hex += advance();
              advance();
              out += String.fromCodePoint(parseInt(hex, 16));
            } else {
              const hex = source.slice(i, i + 4);
              i += 4; col += 4;
              out += String.fromCodePoint(parseInt(hex, 16));
            }
            break;
          }
          case 'z': {
            while (i < n && /\s/.test(peek())) advance();
            break;
          }
          default:
            if (/[0-9]/.test(esc)) {
              let digits = esc;
              while (digits.length < 3 && /[0-9]/.test(peek())) digits += advance();
              out += String.fromCharCode(parseInt(digits, 10));
            } else {
              out += esc;
            }
        }
        continue;
      }
      if (c === '\n') {
        throw new Error(`Unterminated string at ${startLine}:${startCol}`);
      }
      out += advance();
    }
    throw new Error(`Unterminated string at ${startLine}:${startCol}`);
  }

  function readNumber(startLine, startCol) {
    let num = '';
    if (peek() === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
      num += advance() + advance();
      while (/[0-9a-fA-F]/.test(peek())) num += advance();
    } else if (peek() === '0' && (peek(1) === 'b' || peek(1) === 'B')) {
      num += advance() + advance();
      while (/[01]/.test(peek())) num += advance();
    } else {
      while (/[0-9]/.test(peek())) num += advance();
      if (peek() === '.' && /[0-9]/.test(peek(1))) {
        num += advance();
        while (/[0-9]/.test(peek())) num += advance();
      }
      if (peek() === 'e' || peek() === 'E') {
        num += advance();
        if (peek() === '+' || peek() === '-') num += advance();
        while (/[0-9]/.test(peek())) num += advance();
      }
    }
    push('number', num, startLine, startCol);
  }

  function readIdent(startLine, startCol) {
    let id = '';
    while (/[A-Za-z0-9_]/.test(peek())) id += advance();
    const type = KEYWORDS.has(id) ? 'keyword' : 'ident';
    push(type, id, startLine, startCol);
  }

  while (i < n) {
    const c = peek();
    const startLine = line;
    const startCol = col;

    // Whitespace
    if (/\s/.test(c)) { advance(); continue; }

    // Comments
    if (c === '-' && peek(1) === '-') {
      advance(); advance();
      // long comment?
      if (peek() === '[') {
        const eq = tryLongBracket();
        if (eq !== null) {
          readLongString(eq, startLine, startCol, true);
          continue;
        }
      }
      // line comment
      while (i < n && peek() !== '\n') advance();
      continue;
    }

    // Long string
    if (c === '[') {
      const eq = tryLongBracket();
      if (eq !== null) {
        const content = readLongString(eq, startLine, startCol, false);
        push('string', content, startLine, startCol);
        continue;
      }
    }

    // Short string
    if (c === '"' || c === "'") {
      const content = readString(c, startLine, startCol);
      push('string', content, startLine, startCol);
      continue;
    }

    // Number
    if (/[0-9]/.test(c)) {
      readNumber(startLine, startCol);
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(c)) {
      readIdent(startLine, startCol);
      continue;
    }

    // Operators (3-char, 2-char, 1-char)
    const three = source.slice(i, i + 3);
    if (OPS_3.has(three)) {
      advance(); advance(); advance();
      push('op', three, startLine, startCol);
      continue;
    }
    const two = source.slice(i, i + 2);
    if (OPS_2.has(two)) {
      advance(); advance();
      push('op', two, startLine, startCol);
      continue;
    }

    if (PUNCT.has(c)) {
      advance();
      push('punct', c, startLine, startCol);
      continue;
    }

    if (c === '=') {
      advance();
      push('punct', '=', startLine, startCol);
      continue;
    }

    // Unknown
    throw new Error(`Unexpected character '${c}' at ${startLine}:${startCol}`);
  }

  push('eof', '', line, col);
  return tokens;
}
