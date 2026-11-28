import { createRequire } from 'node:module';
const require = createRequire(import.meta.url),
  ts = require(process.argv[2] || 'typescript');
let failed = false;
for (const configPath of [
  'packages/types/tsconfig.json',
  'packages/exam-core/tsconfig.json',
  'packages/exam-config/tsconfig.json',
]) {
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    configPath.slice(0, configPath.lastIndexOf('/')),
  );
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) {
    console.error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: ts.sys.getCurrentDirectory,
        getNewLine: () => '\n',
      }),
    );
    failed = true;
  } else console.log(`Typecheck passed: ${configPath} (TypeScript ${ts.version})`);
}
process.exitCode = failed ? 1 : 0;
