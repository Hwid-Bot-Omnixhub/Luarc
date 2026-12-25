// src/ast.js — AST constructors, traversal, transform helpers

export function isNode(x) {
  return x !== null && typeof x === 'object' && typeof x.type === 'string';
}

export function node(type, props = {}) {
  return { type, ...props };
}

// ---- factory constructors for every parser node ----

export const Chunk       = (body) => node('Chunk', { body });
export const Block       = (body) => node('Block', { body });
export const Local       = (names, init) => node('Local', { names, init });
export const LocalFunction = (name, params, body) => node('LocalFunction', { name, params, body });
export const FunctionDecl  = (path, params, body) => node('FunctionDecl', { path, params, body });
export const If          = (condition, then, elseifs, els) => node('If', { condition, then, elseifs, else: els });
export const While       = (condition, body) => node('While', { condition, body });
export const ForNumeric  = (varName, start, end, step, body) => node('ForNumeric', { varName, start, end, step, body });
export const ForGeneric  = (names, iter, body) => node('ForGeneric', { names, iter, body });
export const Repeat      = (body, condition) => node('Repeat', { body, condition });
export const Return      = (values) => node('Return', { values });
export const Do          = (body) => node('Do', { body });
export const Break       = () => node('Break');
export const Continue    = () => node('Continue');
export const Assignment  = (targets, op, values) => node('Assignment', { targets, op, values });
export const CallStmt    = (call) => node('CallStmt', { call });
export const TypeDecl    = (name) => node('TypeDecl', { name });

export const Ident       = (name) => node('Ident', { name });
export const Number      = (value) => node('Number', { value });
export const String      = (value) => node('String', { value });
export const Bool        = (value) => node('Bool', { value });
export const Nil         = () => node('Nil');
export const Vararg      = () => node('Vararg');
export const BinOp       = (op, left, right) => node('BinOp', { op, left, right });
export const UnOp        = (op, operand) => node('UnOp', { op, operand });
export const Function    = (params, body) => node('Function', { params, body });
export const Paren       = (expr) => node('Paren', { expr });
export const Table       = (fields) => node('Table', { fields });
export const Field       = (object, name) => node('Field', { object, name });
export const Index       = (object, index) => node('Index', { object, index });
export const Call        = (callee, args) => node('Call', { callee, args });
export const MethodCall  = (object, method, args) => node('MethodCall', { object, method, args });

// ---- child iteration ----

export function children(n) {
  const out = [];
  if (!n || typeof n !== 'object') return out;

  const push = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) { if (isNode(x)) out.push(x); }
    } else if (isNode(v)) {
      out.push(v);
    }
  };

  for (const key of Object.keys(n)) {
    if (key === 'type') continue;
    const v = n[key];
    if (Array.isArray(v)) {
      for (const x of v) {
        if (isNode(x)) out.push(x);
        else if (x && typeof x === 'object' && !isNode(x)) {
          // could be elseifs array of {condition, body}
          for (const kk of Object.keys(x)) push(x[kk]);
        }
      }
    } else if (isNode(v)) {
      out.push(v);
    }
  }
  return out;
}

// ---- walk: visit every node, parent-first ----

export function walk(root, visitor) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!isNode(n)) continue;
    visitor(n);
    const kids = children(n);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

// ---- transform: deep clone with per-node replacement ----
// visitor may return a replacement node, or undefined to keep the node.
// Children are processed before the visitor sees the node's replacement (post-order),
// so a visitor can rebuild subtrees bottom-up.

export function transform(root, visitor) {
  function visit(n) {
    if (!isNode(n)) return n;
    const copy = {};
    for (const key of Object.keys(n)) {
      const v = n[key];
      if (isNode(v)) {
        copy[key] = visit(v);
      } else if (Array.isArray(v)) {
        copy[key] = v.map((x) => {
          if (isNode(x)) return visit(x);
          if (x && typeof x === 'object') {
            const o = {};
            for (const kk of Object.keys(x)) {
              o[kk] = isNode(x[kk]) ? visit(x[kk]) : x[kk];
            }
            return o;
          }
          return x;
        });
      } else {
        copy[key] = v;
      }
    }
    const replacement = visitor(copy);
    return replacement === undefined ? copy : replacement;
  }
  return visit(root);
}

// ---- clone ----

export function clone(n) {
  return JSON.parse(JSON.stringify(n));
}

// ---- pretty print for debugging ----

export function inspect(n, indent = 0) {
  if (!isNode(n)) return String(n);
  const pad = '  '.repeat(indent);
  let out = pad + n.type;
  const leaf = [];
  const subs = [];
  for (const [k, v] of Object.entries(n)) {
    if (k === 'type') continue;
    if (isNode(v)) subs.push([k, v]);
    else if (Array.isArray(v) && v.some(isNode)) subs.push([k, v]);
    else leaf.push(`${k}=${JSON.stringify(v)}`);
  }
  if (leaf.length) out += ' ' + leaf.join(' ');
  for (const [k, v] of subs) {
    if (Array.isArray(v)) {
      out += '\n' + pad + '  ' + k + ':';
      for (const item of v) {
        if (isNode(item)) out += '\n' + inspect(item, indent + 2);
        else if (item && typeof item === 'object') {
          for (const [kk, vv] of Object.entries(item)) {
            if (isNode(vv)) out += '\n' + pad + '    ' + kk + ':\n' + inspect(vv, indent + 3);
          }
        }
      }
    } else {
      out += '\n' + pad + '  ' + k + ':\n' + inspect(v, indent + 2);
    }
  }
  return out;
}
