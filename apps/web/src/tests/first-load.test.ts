// What a first visit downloads. The home page must stay light on a phone, so
// the code every page shares may not pull in a game's screen or the pages
// that draw a table: those are fetched when a page needs them. This follows
// the plain imports from main.tsx (an import() starts a separate download
// and is not followed) and fails when one of them gets back in.

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The modules a file loads along with itself: plain imports and re-exports, not types, not import(). */
function plainImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  for (const s of source.statements) {
    if (ts.isImportDeclaration(s)) {
      const named = s.importClause?.namedBindings;
      const onlyTypes = s.importClause?.isTypeOnly
        || (!!named && ts.isNamedImports(named) && !s.importClause?.name && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly));
      if (!onlyTypes) out.push((s.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly) out.push((s.moduleSpecifier as ts.StringLiteral).text);
  }
  return out;
}

const resolve = (from: string, spec: string) =>
  ['', '.ts', '.tsx', '/index.ts'].map((end) => path.resolve(path.dirname(from), spec) + end).find((p) => /\.tsx?$/.test(p) && existsSync(p));

describe('the first download', () => {
  const files = new Set<string>();
  const packages = new Set<string>();
  const follow = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    for (const spec of plainImports(file)) {
      if (!spec.startsWith('.')) { packages.add(spec); continue; }
      const next = resolve(file, spec);
      if (next) follow(next);
    }
  };
  follow(path.join(SRC, 'main.tsx'));
  const names = [...files].map((f) => path.relative(SRC, f).replaceAll(path.sep, '/'));

  it('reaches the pages it should, so the check below is looking at something', () => {
    expect(names).toEqual(expect.arrayContaining(['pages/Home.tsx', 'pages/Setup.tsx', 'glue/index.ts']));
  });

  it('holds no game, no table page and no socket', () => {
    expect([...packages].filter((p) => /^@zekel\/[^/]+\/glue$/.test(p))).toEqual([]);
    expect(names.filter((n) => /^(pages\/(Table|Watch|Gallery|Admin|Dev\w+)\.tsx|table\/|socket\.ts)/.test(n))).toEqual([]);
    expect([...packages]).not.toContain('socket.io-client');
  });
});
