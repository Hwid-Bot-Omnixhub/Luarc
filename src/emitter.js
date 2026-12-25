// src/emitter.js — AST → Luau source text
//
// Walks the AST produced by parser.js (and mutated by the obfuscator passes)
// and emits syntactically valid Luau. Handles precedence correctly, preserves
// semantics for method calls, table constructors, multi-return, etc.
//
// Output is the "raw obfuscated Luau" — before anti_tamper/anti_hook/anti_timing
// wrap it, and before the runtime encoder wraps that. The final script He
// downloads is the wrapped version; this emitter only produces the inner layer.

export function emitChunk(chunk) {
  return emitBlock(chunk.body, 0);
}

// ---------------------------------------------------------------------------
// BLOCK / STATEMENTS
// ---------------------------------------------------------------------------

function emitBlock(body, indent) {
  if (!Array.isArray(body)) return '';
  const pad = '  '.repeat(indent);
  const parts = [];
  for (const stmt of body) {
    const s = emitStmt(stmt, indent);
    if (s !== '') parts.push(pad + s);
  }
  return parts.join('\n');
}

function emitStmt(stmt, indent) {
  if (!stmt) return '';
  switch (stmt.type) {
    case 'Local': {
      const names = stmt.names.join(', ');
      if (!stmt.init || stmt.init.length === 0) {
        return `local ${names}`;
      }
      const init = stmt.init.map(emitExpr).join(', ');
      return `local ${names} = ${init}`;
    }

    case 'LocalFunction': {
      const params = stmt.params.map(emitParam).join(', ');
      const body = emitBlock(stmt.body.body, indent + 1);
      return `local function ${stmt.name}(${params})\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'FunctionDecl': {
      const path = stmt.path.map((p) => {
        if (typeof p === 'string') return p;
        if (p && p.method) return ':' + p.method;
        return String(p);
      }).join('');
      const params = stmt.params.map(emitParam).join(', ');
      const body = emitBlock(stmt.body.body, indent + 1);
      return `function ${path}(${params})\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'If': {
      const pad = '  '.repeat(indent);
      const pad2 = '  '.repeat(indent + 1);
      let out = `if ${emitExpr(stmt.condition)} then\n${emitBlock(stmt.then.body, indent + 1)}`;
      if (Array.isArray(stmt.elseifs)) {
        for (const ei of stmt.elseifs) {
          const cond = emitExpr(ei.condition);
          const eb = emitBlock(ei.body.body, indent + 1);
          out += `\n${pad}elseif ${cond} then\n${eb}`;
        }
      }
      if (stmt.else && stmt.else.body && stmt.else.body.length > 0) {
        out += `\n${pad}else\n${emitBlock(stmt.else.body, indent + 1)}`;
      }
      out += `\n${pad}end`;
      return out;
    }

    case 'While': {
      const body = emitBlock(stmt.body.body, indent + 1);
      return `while ${emitExpr(stmt.condition)} do\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'ForNumeric': {
      let header = `for ${stmt.varName} = ${emitExpr(stmt.start)}, ${emitExpr(stmt.end)}`;
      if (stmt.step) header += `, ${emitExpr(stmt.step)}`;
      const body = emitBlock(stmt.body.body, indent + 1);
      return `${header} do\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'ForGeneric': {
      const names = stmt.names.join(', ');
      const iter = stmt.iter.map(emitExpr).join(', ');
      const body = emitBlock(stmt.body.body, indent + 1);
      return `for ${names} in ${iter} do\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'Repeat': {
      const body = emitBlock(stmt.body.body, indent + 1);
      return `repeat\n${body}\n${'  '.repeat(indent)}until ${emitExpr(stmt.condition)}`;
    }

    case 'Return': {
      if (!stmt.values || stmt.values.length === 0) return 'return';
      return `return ${stmt.values.map(emitExpr).join(', ')}`;
    }

    case 'Do': {
      const body = emitBlock(stmt.body.body, indent + 1);
      return `do\n${body}\n${'  '.repeat(indent)}end`;
    }

    case 'Break':    return 'break';
    case 'Continue': return 'continue';

    case 'TypeDecl':
      return `type ${stmt.name} = any`;

    case 'Assignment': {
      const targets = stmt.targets.map(emitExpr).join(', ');
      const op = stmt.op || '=';
      const values = stmt.values.map(emitExpr).join(', ');
      return `${targets} ${op} ${values}`;
    }

    case 'CallStmt': {
      return emitExpr(stmt.call);
    }

    default: {
      // Fallback — emit as an expression statement if possible
      if (isExprType(stmt.type)) return emitExpr(stmt);
      return `-- [[unhandled:${stmt.type}]]`;
    }
  }
}

function emitParam(p) {
  if (p.vararg) return '...';
  return p.name;
}

// ---------------------------------------------------------------------------
// EXPRESSIONS — precedence aware
// ---------------------------------------------------------------------------

const BIN_PREC = {
  'or': 1, 'and': 2,
  '==': 3, '~=': 3, '<': 3, '>': 3, '<=': 3, '>=': 3,
  '..': 4,
  '+': 5, '-': 5,
  '*': 6, '/': 6, '//': 6, '%': 6,
  '^': 8,
};

const UNARY_PREC = { 'not': 7, '-': 7, '#': 7, '~': 7 };

export function emitExpr(expr) {
  if (!expr) return 'nil';
  if (typeof expr === 'string') return expr;

  switch (expr.type) {
    case 'Ident':  return expr.name;
    case 'Number': return expr.value;
    case 'String': return quoteString(expr.value);
    case 'Bool':   return expr.value ? 'true' : 'false';
    case 'Nil':    return 'nil';
    case 'Vararg': return '...';

    case 'Paren':
      return `(${emitExpr(expr.expr)})`;

    case 'BinOp': {
      const prec = BIN_PREC[expr.op] || 0;
      const left = emitExprPrec(expr.left, prec);
      const right = emitExprPrec(expr.right, prec + (expr.op === '..' || expr.op === '^' ? 0 : 1));
      return `${left} ${expr.op} ${right}`;
    }

    case 'UnOp': {
      const prec = UNARY_PREC[expr.op] || 7;
      const operand = emitExprPrec(expr.operand, prec);
      if (expr.op === 'not') return `not ${operand}`;
      return `${expr.op}${operand}`;
    }

    case 'Function': {
      const params = expr.params.map(emitParam).join(', ');
      const body = emitBlock(expr.body.body, 1);
      return `function(${params})\n${body}\nend`;
    }

    case 'Table': {
      if (!Array.isArray(expr.fields) || expr.fields.length === 0) return '{}';
      const items = expr.fields.map((f) => {
        if (f.kind === 'array') return emitExpr(f.value);
        if (f.kind === 'named') return `${f.key} = ${emitExpr(f.value)}`;
        if (f.kind === 'index') return `[${emitExpr(f.key)}] = ${emitExpr(f.value)}`;
        return emitExpr(f.value);
      });
      return `{ ${items.join(', ')} }`;
    }

    case 'Field':
      return `${emitExprPrec(expr.object, 99)}.${expr.name}`;

    case 'Index':
      return `${emitExprPrec(expr.object, 99)}[${emitExpr(expr.index)}]`;

    case 'Call': {
      const callee = emitExprPrec(expr.callee, 99);
      const args = expr.args.map(emitExpr).join(', ');
      return `${callee}(${args})`;
    }

    case 'MethodCall': {
      const obj = emitExprPrec(expr.object, 99);
      const args = expr.args.map(emitExpr).join(', ');
      return `${obj}:${expr.method}(${args})`;
    }

    default:
      return `nil --[[unhandled:${expr.type}]]`;
  }
}

function emitExprPrec(expr, parentPrec) {
  const s = emitExpr(expr);
  // For simple atoms, no wrapping needed
  if (!expr || !expr.type) return s;
  if (expr.type === 'Ident' || expr.type === 'Number' ||
      expr.type === 'String' || expr.type === 'Bool' ||
      expr.type === 'Nil' || expr.type === 'Paren' ||
      expr.type === 'Call' || expr.type === 'MethodCall' ||
      expr.type === 'Field' || expr.type === 'Index' ||
      expr.type === 'Table') {
    return s;
  }
  if (expr.type === 'BinOp') {
    const prec = BIN_PREC[expr.op] || 0;
    if (prec < parentPrec) return `(${s})`;
  }
  if (expr.type === 'UnOp') {
    if (7 < parentPrec) return `(${s})`;
  }
  return s;
}

function isExprType(t) {
  return ['Ident', 'Number', 'String', 'Bool', 'Nil', 'Vararg',
          'Paren', 'BinOp', 'UnOp', 'Function', 'Table',
          'Field', 'Index', 'Call', 'MethodCall'].includes(t);
}

// ---------------------------------------------------------------------------
// STRING QUOTING
// ---------------------------------------------------------------------------

function quoteString(str) {
  // Escape into a Luau double-quoted string literal.
  // Use decimal escapes \NNN for control/non-ASCII chars.
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20 || c > 0x7e) out += '\\' + c.toString(10).padStart(3, '0');
    else out += str[i];
  }
  out += '"';
  return out;
}
