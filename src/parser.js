// src/parser.js — Luau recursive descent parser → AST

import { lex } from './lexer.js';

export function parse(source) {
  const tokens = lex(source);
  let pos = 0;

  function peek(k = 0) { return tokens[pos + k] || { type: 'eof', value: '' }; }
  function at(type, value) {
    const t = peek();
    return t.type === type && (value === undefined || t.value === value);
  }
  function atValue(value) {
    const t = peek();
    return t.value === value;
  }
  function consume() { return tokens[pos++]; }
  function expect(type, value) {
    const t = peek();
    if (t.type !== type || (value !== undefined && t.value !== value)) {
      throw new Error(`Expected ${type} ${value || ''}, got ${t.type} '${t.value}' at ${t.line}:${t.col}`);
    }
    return consume();
  }
  function expectValue(value) {
    const t = peek();
    if (t.value !== value) {
      throw new Error(`Expected '${value}', got '${t.value}' at ${t.line}:${t.col}`);
    }
    return consume();
  }

  // ---- statements ----

  function parseBlock() {
    const stmts = [];
    while (!at('eof') && !atValue('end') && !atValue('else') && !atValue('elseif') && !atValue('until')) {
      const s = parseStatement();
      if (s) stmts.push(s);
    }
    return { type: 'Block', body: stmts };
  }

  function parseStatement() {
    const t = peek();
    if (t.type === 'keyword') {
      switch (t.value) {
        case 'local': return parseLocal();
        case 'function': return parseFunctionDecl();
        case 'if': return parseIf();
        case 'while': return parseWhile();
        case 'for': return parseFor();
        case 'repeat': return parseRepeat();
        case 'return': return parseReturn();
        case 'do': return parseDo();
        case 'break': consume(); return { type: 'Break' };
        case 'continue': consume(); return { type: 'Continue' };
        case 'type': return parseTypeDecl();
        case 'export': consume(); return parseStatement();
      }
    }

    // assignment or call
    return parseAssignmentOrCall();
  }

  function parseLocal() {
    consume(); // local
    if (at('keyword', 'function')) {
      consume();
      const name = expect('ident').value;
      const params = parseParamList();
      const body = parseBlock();
      expect('keyword', 'end');
      return { type: 'LocalFunction', name, params, body };
    }
    const names = [];
    names.push(expect('ident').value);
    // optional type annotation
    if (at('op', ':')) { skipTypeAnnotation(); }
    while (at('punct', ',')) {
      consume();
      names.push(expect('ident').value);
      if (at('op', ':')) { skipTypeAnnotation(); }
    }
    let init = null;
    if (at('punct', '=')) {
      consume();
      init = parseExprList();
    }
    return { type: 'Local', names, init };
  }

  function parseFunctionDecl() {
    consume(); // function
    const path = [expect('ident').value];
    while (at('punct', '.') || at('punct', ':')) {
      const sep = consume().value;
      const name = expect('ident').value;
      path.push(sep === ':' ? { method: name } : name);
    }
    const params = parseParamList();
    const body = parseBlock();
    expect('keyword', 'end');
    return { type: 'FunctionDecl', path, params, body };
  }

  function parseParamList() {
    expect('punct', '(');
    const params = [];
    while (!at('punct', ')') && !at('eof')) {
      if (at('op', '...')) {
        consume();
        params.push({ name: '...', vararg: true });
      } else {
        const name = expect('ident').value;
        if (at('op', ':')) skipTypeAnnotation();
        params.push({ name, vararg: false });
      }
      if (at('punct', ',')) consume();
      else break;
    }
    expect('punct', ')');
    return params;
  }

  function skipTypeAnnotation() {
    // :: or : followed by type expression — consume until logical boundary
    if (at('op', ':')) consume();
    else if (at('op', '::')) consume();
    else return;
    // consume a type expression: identifiers, dots, generics, unions, functions
    let depth = 0;
    while (!at('eof')) {
      const t = peek();
      if (depth === 0 && (t.value === '=' || t.value === ',' || t.value === ')' ||
          t.value === 'then' || t.value === 'do' || t.value === 'end' ||
          t.value === 'else' || t.value === 'elseif' || t.value === 'until')) break;
      if (t.value === '(' || t.value === '{' || t.value === '<') depth++;
      if (t.value === ')' || t.value === '}' || t.value === '>') depth--;
      consume();
    }
  }

  function parseTypeDecl() {
    consume(); // type
    const name = expect('ident').value;
    skipTypeAnnotation();
    return { type: 'TypeDecl', name };
  }

  function parseIf() {
    consume(); // if
    const cond = parseExpr();
    expect('keyword', 'then');
    const thenBlock = parseBlock();
    const elseifs = [];
    while (at('keyword', 'elseif')) {
      consume();
      const c = parseExpr();
      expect('keyword', 'then');
      const b = parseBlock();
      elseifs.push({ condition: c, body: b });
    }
    let elseBlock = null;
    if (at('keyword', 'else')) {
      consume();
      elseBlock = parseBlock();
    }
    expect('keyword', 'end');
    return { type: 'If', condition: cond, then: thenBlock, elseifs, else: elseBlock };
  }

  function parseWhile() {
    consume();
    const cond = parseExpr();
    expect('keyword', 'do');
    const body = parseBlock();
    expect('keyword', 'end');
    return { type: 'While', condition: cond, body };
  }

  function parseFor() {
    consume(); // for
    const firstName = expect('ident').value;
    if (at('punct', '=')) {
      // numeric for
      consume();
      const start = parseExpr();
      expect('punct', ',');
      const end = parseExpr();
      let step = null;
      if (at('punct', ',')) {
        consume();
        step = parseExpr();
      }
      expect('keyword', 'do');
      const body = parseBlock();
      expect('keyword', 'end');
      return { type: 'ForNumeric', varName: firstName, start, end, step, body };
    }
    // generic for
    const names = [firstName];
    while (at('punct', ',')) {
      consume();
      names.push(expect('ident').value);
    }
    expect('keyword', 'in');
    const iter = parseExprList();
    expect('keyword', 'do');
    const body = parseBlock();
    expect('keyword', 'end');
    return { type: 'ForGeneric', names, iter, body };
  }

  function parseRepeat() {
    consume();
    const body = parseBlock();
    expect('keyword', 'until');
    const cond = parseExpr();
    return { type: 'Repeat', body, condition: cond };
  }

  function parseReturn() {
    consume();
    let values = null;
    if (!at('eof') && !atValue('end') && !atValue('else') && !atValue('elseif') && !atValue('until') && !at('punct', ';')) {
      values = parseExprList();
    }
    if (at('punct', ';')) consume();
    return { type: 'Return', values };
  }

  function parseDo() {
    consume();
    const body = parseBlock();
    expect('keyword', 'end');
    return { type: 'Do', body };
  }

  function parseAssignmentOrCall() {
    const first = parseSuffixed();
    if (at('punct', '=') || at('punct', ',') || isCompoundAssign()) {
      const targets = [first];
      while (at('punct', ',')) {
        consume();
        targets.push(parseSuffixed());
      }
      let op = '=';
      if (isCompoundAssign()) {
        op = consume().value;
      } else {
        expect('punct', '=');
      }
      const values = parseExprList();
      return { type: 'Assignment', targets, op, values };
    }
    return { type: 'CallStmt', call: first };
  }

  function isCompoundAssign() {
    const t = peek();
    return t.type === 'op' && ['+=', '-=', '*=', '/=', '%=', '^=', '..='].includes(t.value);
  }

  // ---- expressions ----

  function parseExprList() {
    const exprs = [parseExpr()];
    while (at('punct', ',')) {
      consume();
      exprs.push(parseExpr());
    }
    return exprs;
  }

  function parseExpr() { return parseOr(); }

  function parseOr() {
    let left = parseAnd();
    while (at('keyword', 'or')) {
      consume();
      const right = parseAnd();
      left = { type: 'BinOp', op: 'or', left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parseCompare();
    while (at('keyword', 'and')) {
      consume();
      const right = parseCompare();
      left = { type: 'BinOp', op: 'and', left, right };
    }
    return left;
  }

  function parseCompare() {
    let left = parseConcat();
    while (true) {
      const t = peek();
      if (t.type === 'op' && ['==', '~=', '<', '>', '<=', '>='].includes(t.value)) {
        consume();
        const right = parseConcat();
        left = { type: 'BinOp', op: t.value, left, right };
      } else break;
    }
    return left;
  }

  function parseConcat() {
    let left = parseAdd();
    if (at('op', '..')) {
      consume();
      const right = parseConcat(); // right-associative
      return { type: 'BinOp', op: '..', left, right };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (at('punct', '+') || at('punct', '-')) {
      const op = consume().value;
      const right = parseMul();
      left = { type: 'BinOp', op, left, right };
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (at('punct', '*') || at('punct', '/') || at('punct', '%') || at('op', '//')) {
      const op = consume().value;
      const right = parseUnary();
      left = { type: 'BinOp', op, left, right };
    }
    return left;
  }

  function parseUnary() {
    if (at('keyword', 'not') || at('punct', '-') || at('punct', '#') || at('op', '~')) {
      const op = consume().value;
      const operand = parseUnary();
      return { type: 'UnOp', op, operand };
    }
    return parsePower();
  }

  function parsePower() {
    const left = parseSuffixed();
    if (at('punct', '^')) {
      consume();
      const right = parseUnary(); // right-assoc
      return { type: 'BinOp', op: '^', left, right };
    }
    return left;
  }

  function parseSuffixed() {
    let expr = parsePrimary();
    while (true) {
      if (at('punct', '.')) {
        consume();
        const name = expect('ident').value;
        expr = { type: 'Field', object: expr, name };
      } else if (at('punct', '[')) {
        consume();
        const index = parseExpr();
        expect('punct', ']');
        expr = { type: 'Index', object: expr, index };
      } else if (at('punct', ':')) {
        consume();
        const method = expect('ident').value;
        const args = parseCallArgs();
        expr = { type: 'MethodCall', object: expr, method, args };
      } else if (at('punct', '(') || at('string') || at('punct', '{')) {
        const args = parseCallArgs();
        expr = { type: 'Call', callee: expr, args };
      } else if (at('op', '::')) {
        skipTypeAnnotation();
      } else break;
    }
    return expr;
  }

  function parseCallArgs() {
    if (at('punct', '(')) {
      consume();
      const args = [];
      if (!at('punct', ')')) {
        args.push(parseExpr());
        while (at('punct', ',')) {
          consume();
          args.push(parseExpr());
        }
      }
      expect('punct', ')');
      return args;
    }
    if (at('string')) {
      const s = consume();
      return [{ type: 'String', value: s.value }];
    }
    if (at('punct', '{')) {
      return [parseTable()];
    }
    throw new Error(`Expected call arguments at ${peek().line}:${peek().col}`);
  }

  function parsePrimary() {
    const t = peek();

    if (t.type === 'number') {
      consume();
      return { type: 'Number', value: t.value };
    }
    if (t.type === 'string') {
      consume();
      return { type: 'String', value: t.value };
    }
    if (t.type === 'keyword') {
      if (t.value === 'nil') { consume(); return { type: 'Nil' }; }
      if (t.value === 'true') { consume(); return { type: 'Bool', value: true }; }
      if (t.value === 'false') { consume(); return { type: 'Bool', value: false }; }
      if (t.value === 'function') {
        consume();
        const params = parseParamList();
        const body = parseBlock();
        expect('keyword', 'end');
        return { type: 'Function', params, body };
      }
    }
    if (t.type === 'ident') {
      consume();
      return { type: 'Ident', name: t.value };
    }
    if (at('punct', '(')) {
      consume();
      const e = parseExpr();
      expect('punct', ')');
      return { type: 'Paren', expr: e };
    }
    if (at('punct', '{')) {
      return parseTable();
    }
    if (at('op', '...')) {
      consume();
      return { type: 'Vararg' };
    }

    throw new Error(`Unexpected token ${t.type} '${t.value}' at ${t.line}:${t.col}`);
  }

  function parseTable() {
    expect('punct', '{');
    const fields = [];
    while (!at('punct', '}') && !at('eof')) {
      if (at('punct', '[')) {
        consume();
        const key = parseExpr();
        expect('punct', ']');
        expect('punct', '=');
        const value = parseExpr();
        fields.push({ kind: 'index', key, value });
      } else if (at('ident') && peek(1).value === '=') {
        const key = consume().value;
        consume(); // =
        const value = parseExpr();
        fields.push({ kind: 'named', key, value });
      } else {
        const value = parseExpr();
        fields.push({ kind: 'array', value });
      }
      if (at('punct', ',') || at('punct', ';')) consume();
      else break;
    }
    expect('punct', '}');
    return { type: 'Table', fields };
  }

  // ---- top level ----
  const body = parseBlock();
  if (!at('eof')) {
    throw new Error(`Unexpected token '${peek().value}' after top-level block at ${peek().line}:${peek().col}`);
  }
  return { type: 'Chunk', body };
}
