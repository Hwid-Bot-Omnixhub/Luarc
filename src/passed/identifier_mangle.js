// src/passes/identifier_mangle.js
//
// Renames every local binding (locals, params, loop vars, function names)
// to a short mangled name. Globals are never renamed — they're resolved at
// runtime and must keep their spelling.
//
// Design:
//   - Uses scope.js's analyze() to build the scope tree.
//   - For each scope, picks fresh short names from a name generator seeded
//     by the RNG. Skips any name that collides with a global or with a name
//     already taken by an outer scope.
//   - Rewrites declarations, params, and references in one pass.
//
// Why this matters:
//   - A dumper sees `local a, b, c = ...` instead of `local health, target,
//     distance = ...`. Semantic naming is gone.
//   - Combined with control_flow, the read becomes a maze of `a`, `b`, `c`
//     with jumps between opaque state ids.
//
// Local budget: unchanged — this pass replaces names, it does not add locals.

import {
  transform,
  Ident,
} from '../ast.js';
import { analyze, GLOBALS } from '../scope.js';

export function identifierMangle(chunk, ctx) {
  const { rng } = ctx;

  // Build scope tree
  const scopeTree = analyze(chunk);

  // Assign new names per scope (top-down, so outer names are known first)
  const renameMap = new Map(); // scope -> Map(oldName -> newName)
  const gen = makeNameGen(rng);
  const usedGlobals = new Set();

  assignScopeNames(scopeTree, renameMap, gen, usedGlobals);

  // Rewrite the AST in one pass using the scope tree
  const scopeByNode = new WeakMap();
  indexScopes(chunk, scopeTree, scopeByNode);

  const newChunk = transform(chunk, (n) => {
    // Rename declarations
    if (n.type === 'Local') {
      const scope = scopeOf(n, scopeByNode);
      n.names = n.names.map(name => renameInScope(scope, name, renameMap));
      return n;
    }
    if (n.type === 'LocalFunction') {
      const scope = scopeOf(n, scopeByNode);
      n.name = renameInScope(scope, n.name, renameMap);
      n.params = renameParams(n.params, scope, renameMap);
      return n;
    }
    if (n.type === 'FunctionDecl') {
      // FunctionDecl assigns to an existing name — rename if it resolves to a local
      const scope = scopeOf(n, scopeByNode);
      if (n.path && n.path.length > 0 && typeof n.path[0] === 'string') {
        n.path[0] = renameInScope(scope, n.path[0], renameMap);
      }
      n.params = renameParams(n.params, scope, renameMap);
      return n;
    }
    if (n.type === 'Function') {
      const scope = scopeOf(n, scopeByNode);
      n.params = renameParams(n.params, scope, renameMap);
      return n;
    }
    if (n.type === 'ForNumeric') {
      const scope = scopeOf(n, scopeByNode);
      n.varName = renameInScope(scope, n.varName, renameMap);
      return n;
    }
    if (n.type === 'ForGeneric') {
      const scope = scopeOf(n, scopeByNode);
      n.names = n.names.map(name => renameInScope(scope, name, renameMap));
      return n;
    }

    // Rename references
    if (n.type === 'Ident') {
      const scope = scopeOf(n, scopeByNode);
      if (scope) {
        const map = renameMap.get(scope);
        if (map && map.has(n.name)) {
          n.name = map.get(n.name);
        }
      }
      return n;
    }
    return undefined;
  });

  ctx.stats.identifiersRenamed = countRenames(renameMap);
  return newChunk;
}

// ---------------------------------------------------------------------------
// SCOPE NAME ASSIGNMENT
// ---------------------------------------------------------------------------

function assignScopeNames(scope, renameMap, gen, usedGlobals) {
  const taken = new Set();
  let s = scope;
  while (s) {
    for (const name of s.bindings.keys()) taken.add(name);
    s = s.parent;
  }
  // Also avoid reusing any global name
  for (const g of GLOBALS) taken.add(g);

  const map = new Map();
  for (const [name, meta] of scope.bindings) {
    if (name === '_' || name === 'self') continue;
    let newName;
    let tries = 0;
    do {
      newName = gen.next().value;
      tries++;
      if (tries > 10000) {
        // Fallback: append a random suffix
        newName = newName + '_' + Math.floor(Math.random() * 99);
      }
    } while (taken.has(newName));
    taken.add(newName);
    map.set(name, newName);
  }
  renameMap.set(scope, map);

  for (const child of scope.children) {
    assignScopeNames(child, renameMap, gen, usedGlobals);
  }
}

// ---------------------------------------------------------------------------
// NAME GENERATOR
// ---------------------------------------------------------------------------

function* makeNameGen(rng) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789';

  // Yield from a shuffled sequence so names aren't alphabetical
  while (true) {
    for (let len = 1; len <= 6; len++) {
      const count = Math.pow(letters.length, len);
      if (len === 1) {
        for (let i = 0; i < count; i++) {
          yield letters[i];
        }
      } else {
        for (let i = 0; i < Math.min(count, 256); i++) {
          let name = '';
          let n = i;
          const first = Math.floor(rng() * letters.length);
          name += letters[first];
          for (let j = 1; j < len; j++) {
            const c = Math.floor(rng() * alnum.length);
            name += alnum[c];
          }
          yield name;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// SCOPE-BY-NODE INDEXING
// ---------------------------------------------------------------------------

function indexScopes(chunk, scopeTree, scopeByNode) {
  // Walk the AST matching the scope tree structure built by analyze().
  // We need to know which scope each node belongs to.
  //
  // Simpler approach: walk AST and scope tree in parallel. But scopes are
  // created in a specific order for each node type. Let's map by order
  // of creation per parent.
  //
  // For each scope, we know its parent. The parent's children array is
  // in the same order they were created. During AST walk, when we hit a node
  // that created a scope, we grab the next child scope.

  const childIndex = new Map();
  function nextChild(scope) {
    const idx = childIndex.get(scope) || 0;
    childIndex.set(scope, idx + 1);
    return scope.children[idx];
  }

  function visit(node, scope) {
    if (!node || typeof node !== 'object') return;
    scopeByNode.set(node, scope);

    if (node.type === 'LocalFunction' ||
        node.type === 'FunctionDecl' ||
        node.type === 'Function') {
      const child = nextChild(scope);
      if (child) {
        scope = child;
        scopeByNode.set(node, scope);
      }
    } else if (node.type === 'If') {
      // If creates: then-scope, elseif-scopes..., else-scope
      // Visit condition first (in parent scope)
      visit(node.condition, scope);
      const thenScope = nextChild(scope);
      visit(node.then, thenScope || scope);
      if (Array.isArray(node.elseifs)) {
        for (const ei of node.elseifs) {
          visit(ei.condition, scope);
          const eiScope = nextChild(scope);
          visit(ei.body, eiScope || scope);
        }
      }
      if (node.else) {
        const elseScope = nextChild(scope);
        visit(node.else, elseScope || scope);
      }
      return;
    } else if (node.type === 'While') {
      visit(node.condition, scope);
      const bodyScope = nextChild(scope);
      visit(node.body, bodyScope || scope);
      return;
    } else if (node.type === 'ForNumeric' || node.type === 'ForGeneric') {
      // iter exprs are in parent scope
      if (node.type === 'ForNumeric') {
        visit(node.start, scope);
        visit(node.end, scope);
        if (node.step) visit(node.step, scope);
      } else {
        if (Array.isArray(node.iter)) {
          for (const e of node.iter) visit(e, scope);
        }
      }
      const bodyScope = nextChild(scope);
      visit(node.body, bodyScope || scope);
      return;
    } else if (node.type === 'Repeat') {
      const bodyScope = nextChild(scope);
      visit(node.body, bodyScope || scope);
      visit(node.condition, bodyScope || scope);
      return;
    } else if (node.type === 'Do') {
      const bodyScope = nextChild(scope);
      visit(node.body, bodyScope || scope);
      return;
    }

    // Generic traversal — recurse into all child fields
    for (const key of Object.keys(node)) {
      if (key === 'type') continue;
      const val = node[key];
      if (Array.isArray(val)) {
        for (const item of val) visit(item, scope);
      } else if (val && typeof val === 'object') {
        visit(val, scope);
      }
    }
  }

  visit(chunk, scopeTree);
}

function scopeOf(node, scopeByNode) {
  return scopeByNode.get(node) || null;
}

// ---------------------------------------------------------------------------
// RENAME HELPERS
// ---------------------------------------------------------------------------

function renameInScope(scope, name, renameMap) {
  if (!scope) return name;
  // Walk up scope chain until we find one with this name
  let s = scope;
  while (s) {
    const map = renameMap.get(s);
    if (map && map.has(name)) return map.get(name);
    s = s.parent;
  }
  return name;
}

function renameParams(params, scope, renameMap) {
  if (!Array.isArray(params)) return params;
  return params.map(p => {
    if (p.vararg) return p;
    return { ...p, name: renameInScope(scope, p.name, renameMap) };
  });
}

function countRenames(renameMap) {
  let total = 0;
  for (const map of renameMap.values()) total += map.size;
  return total;
}
