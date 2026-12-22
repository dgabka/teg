import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "src");
const adapters = ["adapters/host-rex", "adapters/sandbox", "adapters/git", "adapters/forge-github", "adapters/model-login"];
const rules: Readonly<Record<string, readonly string[]>> = {
  protocol: [], record: ["protocol"], kernel: ["protocol", "record"],
  ...Object.fromEntries(adapters.map(name => [name, ["protocol", "kernel"]])),
  daemon: ["protocol", "record", "kernel", ...adapters, "paths"],
  launcher: ["protocol", "adapters/sandbox", "paths"], extension: ["protocol"],
  cli: ["protocol", "paths"], probe: [], paths: [], testkit: [],
};

function moduleOf(file: string): string {
  const parts = relative(src, file).split(sep);
  if (parts[0] === "adapters") return parts.slice(0, 2).join("/");
  return parts[0] === "paths.ts" ? "paths" : parts[0];
}

function entry(module: string): string {
  return module === "paths" ? join(src, "paths.ts") : join(src, module, "index.ts");
}

function specifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) return node.moduleReference.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require"))) return node.arguments[0];
}

function importsPortTypes(node: ts.Node, checker: ts.TypeChecker): boolean {
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return false;
  return clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(item => {
    if (!clause.isTypeOnly && !item.isTypeOnly) return false;
    const alias = checker.getSymbolAtLocation(item.name);
    return alias?.flags === ts.SymbolFlags.Alias && checker.getAliasedSymbol(alias).declarations?.some(declaration =>
      declaration.getSourceFile().fileName === join(src, "kernel", "ports.ts"));
  });
}

test("imports obey docs/CODEBASE.md", () => {
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(fileNames, options);
  const checker = program.getTypeChecker();
  const violations: string[] = [];
  for (const module of Object.keys(rules)) {
    if (!ts.sys.fileExists(entry(module))) violations.push(`Missing entry: ${relative(root, entry(module))}`);
  }
  for (const file of fileNames) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    const isSource = file.startsWith(src + sep);
    const isTest = !isSource || file.endsWith(".test.ts");
    const from = moduleOf(file);
    if (isSource && !Object.hasOwn(rules, from)) violations.push(`Unknown module: ${relative(root, file)}`);
    const visit = (node: ts.Node) => {
      const spec = specifier(node);
      if (spec) {
        const report = (message: string) => {
          const { line } = source.getLineAndCharacterOfPosition(spec.getStart(source));
          violations.push(`${relative(root, file)}:${line + 1}: ${message}`);
        };
        if (!ts.isStringLiteralLike(spec)) {
          report("Module specifiers must be static strings");
        } else {
          const name = spec.text;
          const resolved = ts.resolveModuleName(name, file, options, ts.sys).resolvedModule?.resolvedFileName;
          const target = resolved ?? (name.startsWith(".") || isAbsolute(name) ? resolve(file, "..", name) : "");
          if (target.startsWith(src + sep)) {
            const to = moduleOf(target);
            if ((from !== to || isTest) && target !== entry(to)) report(`Import ${to} through its entry point, not ${name}`);
            if (!isTest && target.endsWith(".test.ts")) report(`Production code cannot import tests: ${name}`);
            if (!isTest && from !== to && from !== "testkit" && !rules[from]?.includes(to)) {
              report(`${from} cannot import ${to}`);
            } else if (!isTest && adapters.includes(from) && to === "kernel" && !importsPortTypes(node, checker)) {
              report(`${from} may import only port types from kernel`);
            }
          } else if (!isTest && target.startsWith(join(root, "tests") + sep)) {
            report(`Production code cannot import tests: ${name}`);
          } else if (!isTest && (
            (name === "node:sqlite" && from !== "record") ||
            (name.startsWith("@earendil-works/pi-coding-agent") && from !== "extension") ||
            (name.startsWith("@anthropic-ai/sandbox-runtime") && from !== "adapters/sandbox")
          )) report(`${from} cannot import ${name}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(violations, []);
});
