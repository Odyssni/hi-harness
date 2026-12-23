import { parse, type AnyNode as Node, type Program } from 'acorn';
import { ancestor } from 'acorn-walk';
import { checkAuthorImport, dependencyName } from './author-boundary.js';

function propertyName(key: Node, computed: boolean) {
  if (key.type === 'Literal') return String(key.value);
  if (!computed && key.type === 'Identifier') return key.name;
  return undefined;
}

export function parseModule(
  text: string,
  filename: string,
  dependencies?: ReadonlyMap<string, string>,
) {
  const program = parse(text, {
    ecmaVersion: 'latest',
    sourceType: filename.endsWith('.cjs') ? 'commonjs' : 'module',
  });
  const imports = new Map<string, 'require' | 'import'>();
  let computed = false;
  function add(source: Node, names: string[] = [], kind: 'require' | 'import' = 'import') {
    const specifier = source.type === 'Literal' ? source.value : undefined;
    if (typeof specifier !== 'string') {
      computed = true;
      return;
    }
    // Only require() can omit the file extension. An ESM use of the same path must still resolve exactly.
    if (kind === 'import' || !imports.has(specifier)) imports.set(specifier, kind);
    const name = dependencyName(specifier);
    const target = dependencies?.get(name);
    return checkAuthorImport(target ? target + specifier.slice(name.length) : specifier, names);
  }

  const namespaces = new Map<string, Map<Node, string | undefined>>();
  const calls = new Map<Node, string>();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') continue;
    const sdk = add(
      statement.source,
      statement.specifiers.flatMap((item) => {
        if (item.type === 'ImportNamespaceSpecifier') return [];
        if (item.type === 'ImportDefaultSpecifier') return ['default'];
        return [
          item.imported.type === 'Identifier' ? item.imported.name : String(item.imported.value),
        ];
      }),
    );
    if (sdk)
      for (const item of statement.specifiers)
        if (item.type === 'ImportNamespaceSpecifier')
          namespaces.set(item.local.name, new Map([[program, sdk]]));
  }

  function namespace(node: Node, parents: Node[]) {
    if (node.type === 'AwaitExpression') return calls.get(node.argument);
    if (node.type === 'CallExpression') return calls.get(node);
    if (node.type !== 'Identifier') return;
    const bindings = namespaces.get(node.name);
    if (!bindings) return;
    // Resolve the nearest binding so a local parameter or variable can shadow an SDK import.
    for (let i = parents.length - 1; i >= 0; i--) {
      const parent = parents[i]!;
      if (bindings.has(parent)) return bindings.get(parent);
      if (
        'params' in parent &&
        parent.params.some((p) => p.type === 'Identifier' && p.name === node.name)
      )
        return;
    }
  }
  function checkProperty(sdk: string, key: Node, dynamic: boolean) {
    const name = propertyName(key, dynamic);
    if (name === undefined) computed = true;
    else checkAuthorImport(sdk, [name]);
  }
  ancestor(program, {
    ExportNamedDeclaration(node) {
      if (node.source)
        add(
          node.source,
          node.specifiers.map(({ local }) =>
            local.type === 'Identifier' ? local.name : String(local.value),
          ),
        );
    },
    ExportAllDeclaration(node) {
      add(node.source);
    },
    ImportExpression(node) {
      const sdk = add(node.source);
      if (sdk) calls.set(node, sdk);
    },
    CallExpression(node) {
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments[0]
      ) {
        const sdk = add(node.arguments[0], [], 'require');
        if (sdk) calls.set(node, sdk);
      }
    },
    MemberExpression(node, _, parents) {
      const sdk = namespace(node.object, parents);
      if (sdk) checkProperty(sdk, node.property, node.computed);
    },
    VariableDeclarator(node, _, parents) {
      const sdk = node.init ? namespace(node.init, parents) : undefined;
      if (node.id.type === 'Identifier' && (sdk || namespaces.has(node.id.name))) {
        const block = parents.filter((p) => p.type === 'BlockStatement').at(-1) ?? program;
        const bindings = namespaces.get(node.id.name) ?? new Map<Node, string | undefined>();
        bindings.set(block, sdk);
        namespaces.set(node.id.name, bindings);
      }
      if (!sdk) return;
      if (node.id.type === 'ObjectPattern')
        for (const field of node.id.properties)
          if (field.type === 'Property') checkProperty(sdk, field.key, field.computed);
    },
  });
  return { program, imports, computed };
}

const helperNames = new Set(['defineChannel', 'defineExtension']);

function collectPatternNames(pattern: Node | null | undefined, out: string[]) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') {
    out.push(pattern.name);
    return;
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'Property') collectPatternNames(prop.value, out);
      else if (prop.type === 'RestElement') collectPatternNames(prop.argument, out);
    }
    return;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) collectPatternNames(element, out);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectPatternNames(pattern.argument, out);
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectPatternNames(pattern.left, out);
  }
}

function rootObjectIdentifier(member: Node): string | undefined {
  let target = member;
  while (target.type === 'MemberExpression') target = target.object;
  return target.type === 'Identifier' ? target.name : undefined;
}

// Inspect literal definitions only. Never evaluate the module, getters or arbitrary calls.
export function staticManifest(
  program: Program,
  name: string,
  kind?: string,
  dependencies?: ReadonlyMap<string, string>,
) {
  const bindings = new Map<string, Node>();
  const sdkNamespaces = new Set<string>();
  const sdkHelpers = new Set<string>();
  const declCounts = new Map<string, number>();
  const mutated = new Set<string>();
  let definition: Node | undefined;
  let forwarded = false;

  function recordDecl(identifier: string) {
    declCounts.set(identifier, (declCounts.get(identifier) ?? 0) + 1);
  }
  function markTargetMutation(target: Node | undefined) {
    if (!target) return;
    if (target.type === 'Identifier') {
      if (target.name !== 'module' && target.name !== 'exports') mutated.add(target.name);
      return;
    }
    if (target.type === 'MemberExpression') {
      const owner = rootObjectIdentifier(target);
      if (owner && owner !== 'module' && owner !== 'exports') mutated.add(owner);
    }
  }

  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      for (const item of statement.specifiers) recordDecl(item.local.name);
      continue;
    }
    const decl =
      statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    if (
      (decl?.type === 'FunctionDeclaration' || decl?.type === 'ClassDeclaration') &&
      decl.id?.type === 'Identifier'
    ) {
      recordDecl(decl.id.name);
    } else if (decl?.type === 'VariableDeclaration') {
      for (const { id, init } of decl.declarations) {
        const names: string[] = [];
        collectPatternNames(id, names);
        for (const bound of names) {
          recordDecl(bound);
          if (!init) mutated.add(bound);
        }
      }
    }
  }

  const mutatingObjectMethods = new Set([
    'assign',
    'defineProperties',
    'defineProperty',
    'setPrototypeOf',
  ]);
  const mutatingReflectMethods = new Set([
    'defineProperty',
    'deleteProperty',
    'set',
    'setPrototypeOf',
  ]);

  ancestor(program, {
    AssignmentExpression(node) {
      if (node.left.type === 'MemberExpression') {
        markTargetMutation(node.left);
        return;
      }
      const names: string[] = [];
      collectPatternNames(node.left, names);
      for (const target of names) mutated.add(target);
    },
    UpdateExpression(node) {
      if (node.argument.type === 'Identifier' || node.argument.type === 'MemberExpression')
        markTargetMutation(node.argument);
    },
    UnaryExpression(node) {
      if (node.operator === 'delete' && node.argument.type === 'MemberExpression')
        markTargetMutation(node.argument);
    },
    CallExpression(node) {
      if (node.callee.type !== 'MemberExpression' || node.callee.object.type !== 'Identifier')
        return;
      const owner = node.callee.object.name;
      const method = propertyName(node.callee.property, node.callee.computed);
      if (!method) return;
      if (
        (owner === 'Object' && mutatingObjectMethods.has(method)) ||
        (owner === 'Reflect' && mutatingReflectMethods.has(method))
      )
        markTargetMutation(node.arguments[0]);
    },
    ForInStatement(node) {
      if (node.left.type === 'VariableDeclaration') return;
      const names: string[] = [];
      collectPatternNames(node.left, names);
      for (const target of names) mutated.add(target);
    },
    ForOfStatement(node) {
      if (node.left.type === 'VariableDeclaration') return;
      const names: string[] = [];
      collectPatternNames(node.left, names);
      for (const target of names) mutated.add(target);
    },
    VariableDeclaration(node, _, parents) {
      if (node.kind !== 'var') return;
      const topStatement = parents[1];
      if (
        topStatement &&
        (topStatement === node ||
          (topStatement.type === 'ExportNamedDeclaration' && topStatement.declaration === node))
      )
        return;
      const insideFunction = parents.some(
        (parent) =>
          parent.type === 'FunctionDeclaration' ||
          parent.type === 'FunctionExpression' ||
          parent.type === 'ArrowFunctionExpression',
      );
      if (!insideFunction) {
        for (const { id } of node.declarations) {
          const names: string[] = [];
          collectPatternNames(id, names);
          for (const bound of names) mutated.add(bound);
        }
      }
    },
  });

  const isImmutable = (identifier: string) =>
    declCounts.get(identifier) === 1 && !mutated.has(identifier);
  const shadowedRequire = (declCounts.get('require') ?? 0) > 0 || mutated.has('require');

  function isPluginSdkSource(source: Node | undefined) {
    if (source?.type !== 'Literal' || typeof source.value !== 'string') return false;
    const pkg = dependencyName(source.value);
    const target = dependencies?.get(pkg);
    const resolved = target ? target + source.value.slice(pkg.length) : source.value;
    return resolved === '@hi-harness/plugin-sdk';
  }
  function resolve(node: Node | undefined): Node | undefined {
    const seen = new Set<Node>();
    while (node?.type === 'Identifier') {
      if (seen.has(node) || !isImmutable(node.name)) return;
      seen.add(node);
      node = bindings.get(node.name);
    }
    return node;
  }
  function isSdkNamespace(node: Node | undefined): boolean {
    let current = node;
    const seen = new Set<Node>();
    while (current?.type === 'Identifier') {
      if (seen.has(current) || !isImmutable(current.name)) return false;
      if (sdkNamespaces.has(current.name)) return true;
      seen.add(current);
      current = bindings.get(current.name);
    }
    if (
      !shadowedRequire &&
      current?.type === 'CallExpression' &&
      !current.optional &&
      current.callee.type === 'Identifier' &&
      current.callee.name === 'require' &&
      current.arguments.length === 1 &&
      isPluginSdkSource(current.arguments[0])
    )
      return true;
    return (
      current?.type === 'AwaitExpression' &&
      current.argument.type === 'ImportExpression' &&
      isPluginSdkSource(current.argument.source)
    );
  }
  function isSdkHelper(node: Node | undefined): boolean {
    let current = node;
    const seen = new Set<Node>();
    while (current?.type === 'Identifier') {
      if (seen.has(current) || !isImmutable(current.name)) return false;
      if (sdkHelpers.has(current.name)) return true;
      seen.add(current);
      current = bindings.get(current.name);
    }
    if (current?.type !== 'MemberExpression' || current.optional) return false;
    const prop = propertyName(current.property, current.computed);
    return prop !== undefined && helperNames.has(prop) && isSdkNamespace(current.object);
  }

  // Process hoisted ESM imports before evaluating top-level variable aliases or destructuring.
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || !isPluginSdkSource(statement.source)) continue;
    for (const item of statement.specifiers) {
      if (!isImmutable(item.local.name)) continue;
      if (item.type === 'ImportNamespaceSpecifier') {
        sdkNamespaces.add(item.local.name);
      } else if (item.type === 'ImportSpecifier') {
        const imported =
          item.imported.type === 'Identifier' ? item.imported.name : String(item.imported.value);
        if (helperNames.has(imported)) sdkHelpers.add(item.local.name);
      }
    }
  }

  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') continue;
    const decl = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (decl?.type === 'VariableDeclaration') {
      for (const { id, init } of decl.declarations) {
        if (id.type === 'ObjectPattern' && init && isSdkNamespace(init)) {
          for (const field of id.properties) {
            if (
              field.type === 'Property' &&
              field.kind === 'init' &&
              field.value.type === 'Identifier' &&
              isImmutable(field.value.name)
            ) {
              const prop = propertyName(field.key, field.computed);
              if (prop && helperNames.has(prop)) sdkHelpers.add(field.value.name);
            }
          }
          continue;
        }
        if (id.type !== 'Identifier' || !init) continue;
        if (isImmutable(id.name)) {
          bindings.set(id.name, init);
          if (isSdkNamespace(init)) sdkNamespaces.add(id.name);
          else if (isSdkHelper(init)) sdkHelpers.add(id.name);
        }
        if (statement.type === 'ExportNamedDeclaration' && id.name === name) definition = id;
      }
    }
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default')
      definition = statement.declaration;
    if (statement.type === 'ExportNamedDeclaration') {
      for (const { exported, local } of statement.specifiers)
        if (exported.type === 'Identifier' && exported.name === name) definition = local;
    }
    if (statement.type === 'ExportAllDeclaration') forwarded = true;
    if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'AssignmentExpression'
    ) {
      const { left, right } = statement.expression;
      if (left.type !== 'MemberExpression' || left.property.type !== 'Identifier') continue;
      if (
        left.object.type === 'Identifier' &&
        left.object.name === 'module' &&
        left.property.name === 'exports'
      ) {
        if (name === 'default') definition = right;
        else if (right.type === 'ObjectExpression') definition = fields(right)?.get(name);
      }
      if (
        left.property.name === name &&
        ((left.object.type === 'Identifier' && left.object.name === 'exports') ||
          (left.object.type === 'MemberExpression' &&
            left.object.object.type === 'Identifier' &&
            left.object.object.name === 'module' &&
            left.object.property.type === 'Identifier' &&
            left.object.property.name === 'exports'))
      )
        definition = right;
    }
  }
  if (!definition) {
    if (forwarded && name !== 'default') return;
    throw new Error('Missing plugin export: ' + name);
  }
  function fields(node: Node | undefined) {
    if (node?.type !== 'ObjectExpression') return;
    const properties = new Map<string, Node>();
    for (const field of node.properties) {
      if (field.type !== 'Property' || field.computed || field.kind !== 'init') return;
      const key = field.key;
      if (key.type === 'Identifier' || key.type === 'Literal')
        properties.set(key.type === 'Identifier' ? key.name : String(key.value), field.value);
    }
    return properties;
  }
  // Limit recursive expansion of references in generated JavaScript.
  let budget = 4096;
  function literal(input: Node, depth: number): unknown {
    if (depth > 32 || --budget < 0) return;
    const node = resolve(input);
    if (node?.type === 'Literal') return node.value;
    if (node?.type === 'ArrayExpression') {
      const items = [];
      for (const child of node.elements) {
        const item = child && literal(child, depth + 1);
        if (item === undefined) return;
        items.push(item);
      }
      return items;
    }
    const entries = fields(node);
    if (!entries) return;
    const value: Record<string, unknown> = Object.create(null);
    for (const [key, child] of entries) {
      const item = literal(child, depth + 1);
      if (item === undefined) return;
      value[key] = item;
    }
    return value;
  }

  let plugin = resolve(definition);
  if (plugin?.type === 'CallExpression' && !plugin.optional) {
    const call = plugin;
    if (call.arguments[0]?.type !== 'SpreadElement' && isSdkHelper(call.callee))
      plugin = resolve(call.arguments[0]);
  }
  if (plugin?.type === 'Literal') throw new Error('Expected a plugin definition');
  const properties = fields(plugin);
  if (!properties) return;
  const manifest = properties.get('manifest');
  const key = kind === 'channel' && !properties.has('create') ? 'setup' : 'create';
  if (!properties.has(key) || resolve(properties.get(key))?.type === 'Literal')
    throw new Error('Missing plugin factory: ' + key);
  if (!manifest) throw new Error('Missing plugin manifest');
  return literal(manifest, 0);
}
