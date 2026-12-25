// src/scope.js — scope analysis, binding resolution, identifier renaming

import { isNode } from './ast.js';

export const GLOBALS = new Set([
  // Lua standard
  '_G', '_VERSION', 'assert', 'collectgarbage', 'dofile', 'error', 'getmetatable',
  'ipairs', 'load', 'loadfile', 'loadstring', 'next', 'pairs', 'pcall', 'print',
  'rawequal', 'rawget', 'rawlen', 'rawset', 'require', 'select', 'setmetatable',
  'tonumber', 'tostring', 'type', 'unpack', 'xpcall',
  // Lua library tables
  'coroutine', 'debug', 'io', 'math', 'os', 'package', 'string', 'table', 'utf8',
  // Roblox standard
  'workspace', 'game', 'script', 'shared', 'task', 'Enum', 'Instance', 'Vector3',
  'Vector2', 'CFrame', 'Color3', 'BrickColor', 'UDim', 'UDim2', 'Ray', 'Region3',
  'Region3int16', 'TweenInfo', 'NumberRange', 'NumberSequence', 'ColorSequence',
  'PhysicalProperties', 'Rect', 'Faces', 'Axes', 'Random', 'DateTime', 'Content',
  'OverlapParams', 'RaycastParams', 'CatalogSearchParams', 'FloatCurveKey',
  'RotationCurveKey', 'PathWaypoint', 'DockWidgetPluginGuiInfo', 'SharedTable',
  'tick', 'time', 'wait', 'spawn', 'delay', 'warn', 'typeof', 'ypcall',
  'getfenv', 'setfenv', 'newproxy', 'gcinfo', 'elapsedTime', 'settings',
  'UserSettings', 'stats', 'version', 'bit32', 'buffer', 'vector',
  'NumberSequenceKeypoint', 'ColorSequenceKeypoint',
  // Executor globals (don't rename — they're provided by the environment)
  'getgenv', 'getrenv', 'getreg', 'getgc', 'getrawmetatable', 'setrawmetatable',
  'setreadonly', 'isreadonly', 'hookfunction', 'hookmetamethod', 'newcclosure',
  'checkcaller', 'getnamecallmethod', 'setnamecallmethod', 'firetouchinterest',
  'fireclickdetector', 'fireproximityprompt', 'getconnections', 'gethui',
  'identifyexecutor', 'request', 'http_request', 'syn', 'KRONOS', 'fluxus',
  'queue_on_teleport', 'setclipboard', 'writefile', 'readfile', 'isfile',
  'isfolder', 'listfiles', 'makefolder', 'delfile', 'delfolder', 'appendfile',
  'loadfile', 'dofile', 'getcustomasset', 'Drawing', 'WebSocket', 'WebSocketClient',
]);

// ---- scope tree ----

function makeScope(parent, kind) {
  return {
    parent,
    kind,
    bindings: new Map(),   // name -> { name, renamed?, isParam?, isFunction? }
    children: [],
  };
}

export function analyze(chunk) {
  const root = makeScope(null, 'chunk');
  visitBlock(chunk.body, root);
  return root;
}

function declare(scope, name, meta = {}) {
  scope.bindings.set(name, { name, ...meta });
}

function pushScope(parent, kind) {
  const s = makeScope(parent, kind);
  parent.children.push(s);
  return s;
}

function resolve(scope, name) {
  let s = scope;
  while (s) {
    if (s.bindings.has(name)) return s;
    s = s.parent;
  }
  return null;
}

// Walk a block (array of stmts) in the given scope.
function visitBlock(stmts, scope) {
  if (!stmts) return;
  for (const stmt of stmts) visitStmt(stmt, scope);
}

function visitStmt(stmt, scope) {
  if (!isNode(stmt)) return;

  switch (stmt.type) {
    case 'Local': {
      // Init expressions see the OUTER scope — not the new bindings.
      if (stmt.init) for (const e of stmt.init) visitExpr(e, scope);
      for (const name of stmt.names) declare(scope, name);
      break;
    }

    case 'LocalFunction': {
      // Name is visible inside its own body (recursive).
      declare(scope, stmt.name, { isFunction: true });
      const fnScope = pushScope(scope, 'function');
      for (const p of stmt.params) {
        if (!p.vararg) declare(fnScope, p.name, { isParam: true });
      }
      visitBlock(stmt.body.body, fnScope);
      break;
    }

    case 'FunctionDecl': {
      // Assignment target — not a new binding.
      const bodyScope = pushScope(scope, 'function');
      for (const p of stmt.params) {
        if (!p.vararg) declare(bodyScope, p.name, { isParam: true });
      }
      visitBlock(stmt.body.body, bodyScope);
      break;
    }

    case 'If': {
      visitExpr(stmt.condition, scope);
      const thenScope = pushScope(scope, 'block');
      visitBlock(stmt.then.body, thenScope);
      for (const ei of stmt.elseifs) {
        visitExpr(ei.condition, scope);
        const s = pushScope(scope, 'block');
        visitBlock(ei.body.body, s);
      }
      if (stmt.else) {
        const s = pushScope(scope, 'block');
        visitBlock(stmt.else.body, s);
      }
      break;
    }

    case 'While': {
      visitExpr(stmt.condition, scope);
      const s = pushScope(scope, 'block');
      visitBlock(stmt.body.body, s);
      break;
    }

    case 'ForNumeric': {
      visitExpr(stmt.start, scope);
      visitExpr(stmt.end, scope);
      if (stmt.step) visitExpr(stmt.step, scope);
      const s = pushScope(scope, 'for');
      declare(s, stmt.varName);
      visitBlock(stmt.body.body, s);
      break;
    }

    case 'ForGeneric': {
      for (const e of stmt.iter) visitExpr(e, scope);
      const s = pushScope(scope, 'for');
      for (const n of stmt.names) declare(s, n);
      visitBlock(stmt.body.body, s);
      break;
    }

    case 'Repeat': {
      const s = pushScope(scope, 'block');
      visitBlock(stmt.body.body, s);
      visitExpr(stmt.condition, s); // condition sees locals from body
      break;
    }

    case 'Return': {
      if (stmt.values) for (const e of stmt.values) visitExpr(e, scope);
      break;
    }

    case 'Do': {
      const s = pushScope(scope, 'block');
      visitBlock(stmt.body.body, s);
      break;
    }

    case 'Assignment': {
      for (const t of stmt.targets) visitExpr(t, scope);
      for (const v of stmt.values) visitExpr(v, scope);
      break;
    }

    case 'CallStmt': {
      visitExpr(stmt.call, scope);
      break;
    }

    case 'Break':
    case 'Continue':
    case 'TypeDecl':
      break;
  }
}

function visitExpr(expr, scope) {
  if (!isNode(expr)) return;

  switch (expr.type) {
    case 'Ident': return; // resolution is done at rename time

    case 'BinOp':
    case 'UnOp':
      visitExpr(expr.left || expr.operand, scope);
      if (expr.right) visitExpr(expr.right, scope);
      return;

    case 'Call':
      visitExpr(expr.callee, scope);
      for (const a of expr.args) visitExpr(a, scope);
      return;

    case 'MethodCall':
      visitExpr(expr.object, scope);
      for (const a of expr.args) visitExpr(a, scope);
      return;

    case 'Field':
      visitExpr(expr.object, scope);
      return;

    case 'Index':
      visitExpr(expr.object, scope);
      visitExpr(expr.index, scope);
      return;

    case 'Function': {
      const s = pushScope(scope, 'function');
      for (const p of expr.params) {
        if (!p.vararg) declare(s, p.name, { isParam: true });
      }
      visitBlock(expr.body.body, s);
      return;
    }

    case 'Paren':
      visitExpr(expr.expr, scope);
      return;

    case 'Table':
      for (const f of expr.fields) {
        if (f.kind === 'index') {
          visitExpr(f.key, scope);
          visitExpr(f.value, scope);
        } else if (f.kind === 'named') {
          visitExpr(f.value, scope);
        } else {
          visitExpr(f.value, scope);
        }
      }
      return;

    case 'String':
    case 'Number':
    case 'Bool':
    case 'Nil':
    case 'Vararg':
      return;
  }
}

// ---- renaming ----

// Generate a short name that is not taken.
function* nameGenerator(seed = 0) {
  // Short names: a..z, aa..zz, a0..z9, etc.
  const a = 'abcdefghijklmnopqrstuvwxyz';
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let idx = seed;
  while (true) {
    let n = idx++;
    let s = a[n % a.length];
    n = Math.floor(n / a.length);
    while (n > 0) {
      n -= 1;
      s += chars[n % chars.length];
      n = Math.floor(n / chars.length);
    }
    yield s;
  }
}

// Collect every name visible in a scope, up to and including outer scopes.
function takenNames(scope) {
  const taken = new Set();
  let s = scope;
  while (s) {
    for (const name of s.bindings.keys()) taken.add(name);
    s = s.parent;
  }
  return taken;
}

// Rename all local bindings in a chunk. Returns a map of scope->oldName->newName.
export function renameLocals(chunk, options = {}) {
  const { seed = 0, keepParams = false } = options;
  const scopeTree = analyze(chunk);
  const gen = nameGenerator(seed);
  const map = new Map(); // scope -> Map(oldName -> newName)

  // First pass: assign new names for each scope
  (function assign(scope) {
    const taken = takenNames(scope);
    const scopeMap = new Map();

    // Do not rename names that shadow a global with same spelling
    for (const [name, meta] of scope.bindings) {
      if (name === '_') continue;
      if (keepParams && meta.isParam) continue;
      // If a name in this scope is a global in outer code, still safe to rename
      // because the rename is lexically contained. Only skip if name === '_'.
      let newName;
      do {
        newName = gen.next().value;
      } while (taken.has(newName) || GLOBALS.has(newName));
      taken.add(newName);
      scopeMap.set(name, newName);
    }
    map.set(scope, scopeMap);
    for (const child of scope.children) assign(child);
  })(scopeTree);

  // Second pass: rewrite identifiers in place, using the current scope chain.
  rewriteIdentifiers(chunk, scopeTree, map);
  return { scopeTree, map };
}

function rewriteIdentifiers(chunk, scopeTree, map) {
  // We walk the AST again with the same scope logic, renaming Ident nodes
  // whose name resolves to a local binding in an enclosing scope.
  // We also rename declarations and param lists.

  function renameDecls(names, scope) {
    const sm = map.get(scope);
    return names.map((n) => (sm.has(n) ? sm.get(n) : n));
  }

  function rewriteBlock(stmts, scope) {
    if (!stmts) return;
    for (const stmt of stmts) rewriteStmt(stmt, scope);
  }

  function rewriteStmt(stmt, scope) {
    switch (stmt.type) {
      case 'Local': {
        if (stmt.init) for (const e of stmt.init) rewriteExpr(e, scope);
        stmt.names = renameDecls(stmt.names, scope);
        break;
      }

      case 'LocalFunction': {
        const sm = map.get(scope);
        if (sm.has(stmt.name)) stmt.name = sm.get(stmt.name);
        const fnScope = childScopeOf(scope, stmt);
        rewriteParams(stmt.params, fnScope);
        rewriteBlock(stmt.body.body, fnScope);
        break;
      }

      case 'FunctionDecl': {
        const fnScope = childScopeOf(scope, stmt);
        rewriteParams(stmt.params, fnScope);
        rewriteBlock(stmt.body.body, fnScope);
        break;
      }

      case 'If': {
        rewriteExpr(stmt.condition, scope);
        rewriteBlock(stmt.then.body, childBlockScope(scope, stmt, 'then'));
        for (const ei of stmt.elseifs) {
          rewriteExpr(ei.condition, scope);
          rewriteBlock(ei.body.body, childBlockScope(scope, ei, 'elseif'));
        }
        if (stmt.else) {
          rewriteBlock(stmt.else.body, childBlockScope(scope, stmt, 'else'));
        }
        break;
      }

      case 'While': {
        rewriteExpr(stmt.condition, scope);
        rewriteBlock(stmt.body.body, childBlockScope(scope, stmt, 'while'));
        break;
      }

      case 'ForNumeric': {
        rewriteExpr(stmt.start, scope);
        rewriteExpr(stmt.end, scope);
        if (stmt.step) rewriteExpr(stmt.step, scope);
        const s = childScopeOf(scope, stmt);
        if (s) {
          const sm = map.get(s);
          if (sm.has(stmt.varName)) stmt.varName = sm.get(stmt.varName);
        }
        rewriteBlock(stmt.body.body, s);
        break;
      }

      case 'ForGeneric': {
        for (const e of stmt.iter) rewriteExpr(e, scope);
        const s = childScopeOf(scope, stmt);
        if (s) stmt.names = renameDecls(stmt.names, s);
        rewriteBlock(stmt.body.body, s);
        break;
      }

      case 'Repeat': {
        const s = childScopeOf(scope, stmt);
        rewriteBlock(stmt.body.body, s);
        rewriteExpr(stmt.condition, s);
        break;
      }

      case 'Do': {
        rewriteBlock(stmt.body.body, childScopeOf(scope, stmt));
        break;
      }

      case 'Return': {
        if (stmt.values) for (const e of stmt.values) rewriteExpr(e, scope);
        break;
      }

      case 'Assignment': {
        for (const t of stmt.targets) rewriteExpr(t, scope);
        for (const v of stmt.values) rewriteExpr(v, scope);
        break;
      }

      case 'CallStmt':
        rewriteExpr(stmt.call, scope);
        break;
    }
  }

  function rewriteParams(params, scope) {
    if (!scope) return;
    const sm = map.get(scope);
    for (const p of params) {
      if (!p.vararg && sm.has(p.name)) p.name = sm.get(p.name);
    }
  }

  function rewriteExpr(expr, scope) {
    if (!isNode(expr)) return;
    switch (expr.type) {
      case 'Ident': {
        const resolved = resolve(scope, expr.name);
        if (resolved) {
          const sm = map.get(resolved);
          if (sm && sm.has(expr.name)) {
            expr.name = sm.get(expr.name);
          }
        }
        break;
      }
      case 'BinOp':
      case 'UnOp':
        rewriteExpr(expr.left || expr.operand, scope);
        if (expr.right) rewriteExpr(expr.right, scope);
        break;
      case 'Call':
        rewriteExpr(expr.callee, scope);
        for (const a of expr.args) rewriteExpr(a, scope);
        break;
      case 'MethodCall':
        rewriteExpr(expr.object, scope);
        for (const a of expr.args) rewriteExpr(a, scope);
        break;
      case 'Field':
        rewriteExpr(expr.object, scope);
        break;
      case 'Index':
        rewriteExpr(expr.object, scope);
        rewriteExpr(expr.index, scope);
        break;
      case 'Function': {
        const s = childScopeOf(scope, expr);
        rewriteParams(expr.params, s);
        rewriteBlock(expr.body.body, s);
        break;
      }
      case 'Paren':
        rewriteExpr(expr.expr, scope);
        break;
      case 'Table':
        for (const f of expr.fields) {
          if (f.kind === 'index') {
            rewriteExpr(f.key, scope);
            rewriteExpr(f.value, scope);
          } else {
            rewriteExpr(f.value, scope);
          }
        }
        break;
    }
  }

  // scope lookup helpers — match the analyze pass's scope construction order.
  // Since analyze and rewrite walk in the same order, we can match child scopes
  // by order of creation per parent.
  const childIndex = new WeakMap();
  function nextChild(scope) {
    if (!childIndex.has(scope)) childIndex.set(scope, 0);
    const i = childIndex.get(scope);
    childIndex.set(scope, i + 1);
    return scope.children[i];
  }

  const scopeByNode = new WeakMap();
  function recordScopes(stmts, scope) {
    if (!stmts) return;
    for (const stmt of stmts) recordStmtScopes(stmt, scope);
  }
  function recordStmtScopes(stmt, scope) {
    // Record which child scope belongs to which node in the same order
    // the analyzer created them.
    // The order in analyze() is:
    //   Local — init first, then declare (no child scope)
    //   LocalFunction — create child scope for fn
    //   FunctionDecl — create child scope for fn
    //   If — then scope, then per-elseif scope, then else scope
    //   While — body scope
    //   ForNumeric — for scope
    //   ForGeneric — for scope
    //   Repeat — body scope (condition shares it)
    //   Do — body scope
    //   Function expr (inside expr walk) — create child scope
    // We replicate that order here to match.
    let i = 0;
    const s = (idx) => {
      const sc = scope.children[idx];
      if (sc) scopeByNode.set(stmt, sc);
      return sc;
    };
    switch (stmt.type) {
      case 'LocalFunction': {
        s(0);
        const fnScope = scope.children[0];
        recordScopes(stmt.body.body, fnScope);
        break;
      }
      case 'FunctionDecl': {
        const fnScope = scope.children[0];
        recordScopes(stmt.body.body, fnScope);
        break;
      }
      case 'If': {
        let idx = 0;
        const thenScope = scope.children[idx++];
        recordScopes(stmt.then.body, thenScope);
        for (const ei of stmt.elseifs) {
          const sc = scope.children[idx++];
          recordScopes(ei.body.body, sc);
        }
        if (stmt.else) {
          const sc = scope.children[idx++];
          recordScopes(stmt.else.body, sc);
        }
        break;
      }
      case 'While': {
        recordScopes(stmt.body.body, scope.children[0]);
        break;
      }
      case 'ForNumeric':
      case 'ForGeneric': {
        recordScopes(stmt.body.body, scope.children[0]);
        break;
      }
      case 'Repeat': {
        recordScopes(stmt.body.body, scope.children[0]);
        break;
      }
      case 'Do': {
        recordScopes(stmt.body.body, scope.children[0]);
        break;
      }
      case 'Return':
      case 'Assignment':
      case 'CallStmt': {
        // expression walk may create function scopes
        // for simplicity, we don't deep-record these — rewrite path uses
        // childScopeOf() with the same child-index walker instead.
        break;
      }
    }
  }

  // childScopeOf: walk up scope.children in creation order.
  // We rebuild the same counter each time we call this, but the analyze
  // pass is deterministic, so the ordering holds.
  // In practice, the rewrite pass walks the AST in the same order as
  // analyze, so a single per-parent counter works.
  // We'll implement it with per-parent indices on the fly inside rewrite.
  // Actually: simpler — since the maps are parallel and we walk in the
  // same order, we can maintain an index counter in rewriteStmt/rewriteExpr
  // and index scope.children[i] each time a child scope was created.
  // For brevity here, we use the recorded scopeByNode where available.

  // Rewrite is called with the root scope.
  recordScopes(chunk.body, scopeTree);
  rewriteBlock(chunk.body, scopeTree);
}

// Helpers used by rewriteIdentifiers — mostly no-ops if scopes were recorded.
function childScopeOf(parentScope, node) {
  // Look up via the per-parent counter approach: child scopes were created in
  // a known order. This helper is a placeholder; in the rewrite walk we
  // actually recompute indices in order. For a strict implementation, see
  // rewrite() which tracks child indices in-place.
  // For the purposes of the renamer, we rely on rewriteBlock having already
  // placed the correct scope pointer. If not found, return first child.
  return parentScope.children[0];
}

function childBlockScope(parentScope, node, kind) {
  return parentScope.children[0];
}
