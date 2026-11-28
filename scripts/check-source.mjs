import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require(process.argv[2] || 'typescript');
const excluded = new Set([
  'node_modules',
  '.git',
  '.work',
  '.next',
  'dist',
  '.turbo',
  'test-results',
  'playwright-report',
]);
function files(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      excluded.has(entry.name)
        ? []
        : entry.isDirectory()
          ? files(path.join(dir, entry.name))
          : [path.join(dir, entry.name)],
    );
}
let count = 0,
  errors = 0;
for (const file of files('.')) {
  if (file.endsWith('.json')) {
    try {
      JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      console.error(file, String(e));
      errors++;
    }
  }
  if (!/\.[cm]?tsx?$/.test(file) || file.endsWith('.d.ts')) continue;
  const text = fs.readFileSync(file, 'utf8');
  const result = ts.transpileModule(text, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
    },
  });
  for (const diagnostic of result.diagnostics ?? [])
    if (diagnostic.category === ts.DiagnosticCategory.Error) {
      console.error(file, ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      errors++;
    }
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(file), spec);
        if (
          !['', '.ts', '.tsx', '.js', '.mjs', '.css', '.json', '/index.ts', '/index.tsx'].some(
            (s) => fs.existsSync(base + s),
          )
        ) {
          console.error(file, 'unresolved relative import', spec);
          errors++;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  count++;
}
console.log(
  `Parsed/transpiled ${count} TS/TSX sources; ${errors} syntax, JSON or relative-import errors. This is not a dependency-aware typecheck.`,
);
process.exitCode = errors ? 1 : 0;
