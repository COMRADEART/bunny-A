// Which source file loads which. Used by import-boundaries.test.mjs; run it directly to print the loops and the unused files.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const slash = (path) => path.replaceAll("\\", "/");
export const isTest = (path) => /\.(test|fixture)\.|-fixtures\.|(^|\/)(fixtures|testing)\//.test(path);

/** Every module specifier of a file. `load` is false for `import type` / `export type`, which vanish before the code runs. */
export function specifiers(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, path.endsWith("x") ? ts.ScriptKind.TSX : undefined);
  const found = [];
  const add = (node, load) => { if (node && ts.isStringLiteralLike(node)) found.push({ name: node.text, load }); };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, !node.importClause?.isTypeOnly);
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, !node.isTypeOnly);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], true);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, false);
    // A worker or a helper program is started by its address: new URL("./x.ts", import.meta.url).
    else if (ts.isNewExpression(node) && node.expression.kind === ts.SyntaxKind.Identifier && node.expression.escapedText === "URL") add(node.arguments?.[0], true);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** @returns {Map<string, Map<string, boolean>>} file -> the files it names -> whether that loads them */
export function importGraph(root) {
  const files = new Set(globSync("{src,scripts,install,tools}/**/*.{ts,tsx,mjs}", { cwd: root }).map(slash).filter((path) => !path.endsWith(".d.ts") && !path.includes("node_modules/")));
  const graph = new Map();
  for (const path of files) {
    const targets = new Map();
    for (const { name, load } of specifiers(path, readFileSync(join(root, path), "utf8"))) {
      const base = name.startsWith("@/") ? `src/${name.slice(2)}` : name.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), name.split("?")[0])) : null;
      const target = base && [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}.mjs`].find((candidate) => files.has(candidate));
      if (target) targets.set(target, load || targets.get(target) === true);
    }
    graph.set(path, targets);
  }
  return graph;
}

export function reached(graph, entries) {
  const seen = new Set(), queue = [...entries];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path) || !graph.has(path)) continue;
    seen.add(path); queue.push(...graph.get(path).keys());
  }
  return seen;
}

/** Groups of files that load each other in a circle, largest first. With `types`, type-only imports count too. */
export function loops(graph, types = false) {
  const index = new Map(), low = new Map(), stack = [], open = new Set(), found = [];
  const walk = (path) => {
    index.set(path, index.size); low.set(path, index.get(path)); stack.push(path); open.add(path);
    for (const [target, load] of graph.get(path) ?? []) {
      if (!load && !types) continue;
      if (!index.has(target)) { walk(target); low.set(path, Math.min(low.get(path), low.get(target))); }
      else if (open.has(target)) low.set(path, Math.min(low.get(path), index.get(target)));
    }
    if (low.get(path) !== index.get(path)) return;
    const group = [];
    for (let member; member !== path;) { member = stack.pop(); open.delete(member); group.push(member); }
    if (group.length > 1) found.push(group.sort());
  };
  for (const path of graph.keys()) if (!index.has(path)) walk(path);
  return found.sort((a, b) => b.length - a.length);
}

export const entries = (graph) => [...graph.keys()].filter((path) => ["scripts/bunny-host.mjs", "scripts/bunny-companion.mjs", "src/router.tsx"].includes(path) || path.startsWith("install/") || path.startsWith("src/routes/"));
export const unused = (graph) => { const live = reached(graph, entries(graph)); return [...graph.keys()].filter((path) => path.startsWith("src/") && !isTest(path) && path !== "src/routeTree.gen.ts" && !live.has(path)).sort(); };

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === process.argv[1]) {
  const graph = importGraph(join(dirname(fileURLToPath(import.meta.url)), ".."));
  console.log(JSON.stringify({ files: graph.size, unused: unused(graph), loops: loops(graph), typeLoops: loops(graph, true).map((group) => group.length) }, null, 2));
}
