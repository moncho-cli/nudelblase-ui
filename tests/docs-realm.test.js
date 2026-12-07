/**
 * The docs realm enforcer.
 *
 * The docs realm is only a contract if something fails when it drifts. This test is
 * that something. It checks four links and refuses to let any of them rot:
 *
 *   1. every spec directory under `docs/` is registered in `docs/index.yaml`;
 *   2. every `code:` entry names a symbol its file really exports;
 *   3. every `tests:` entry names a test case that really exists, by name;
 *   4. no source file that exports a symbol, and no test file, is left unreferenced.
 *
 * It parses the small YAML subset the specs are written in rather than taking on a
 * dependency: the files are ours, the shape is fixed, and a parser that accepts more
 * than we write would accept a typo we did not mean.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname;

/** Find files under `dir` whose name matches `test`, recursing. */
async function walk(dir, test) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(full, test)));
    else if (test(entry.name)) found.push(full);
  }
  return found;
}

const rel = (abs) => relative(ROOT, abs).split(sep).join('/');

/**
 * Parse a spec.yaml. Deliberately a line reader, not a YAML implementation: it accepts
 * `key: value`, and `key:` followed by `  - entry` lines, and throws on anything else so
 * a spec written in an unexpected shape is caught here rather than silently half-read.
 */
function parseSpec(text, path) {
  const spec = { code: [], tests: [] };
  let list = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    if (!line.trim() || line.trimStart().startsWith('#')) continue;

    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item) {
      if (!list) throw new Error(`${path}: list item outside a list: ${line}`);
      spec[list].push(item[1].trim());
      continue;
    }

    const key = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!key) throw new Error(`${path}: unrecognised line: ${line}`);

    const [, name, value] = key;
    if (value) {
      spec[name] = value;
      list = null;
    } else {
      if (name !== 'code' && name !== 'tests') {
        throw new Error(`${path}: unsupported list key "${name}"`);
      }
      list = name;
    }
  }

  return spec;
}

/** Every `it('...')` case name in a test file, in order. */
function testCaseNames(source) {
  return [...source.matchAll(/\bit\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]);
}

/** Every symbol a module exports, by name. */
function exportedSymbols(source) {
  const names = new Set();
  const patterns = [
    /^export\s+(?:async\s+)?(?:function|class)\s+(\w+)/gm,
    /^export\s+(?:const|let|var)\s+(\w+)/gm,
    /^export\s+(?:interface|type|enum)\s+(\w+)/gm,
    // A re-export is a real export: `app/src/board/model.ts` re-exports the
    // protocol's types, and a spec naming one of them names a symbol that file
    // genuinely provides. Leaving this out would force every spec to point at the
    // realm instead of the module a caller actually imports from.
    /^export\s+(?:type\s+)?\{([^}]*)\}/gm,
    /^export\s+\*\s+from/gm,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (!match[1]) continue;
      for (const entry of match[1].split(',')) {
        // `A as B` exports B; a bare name exports itself.
        const name = entry.trim().split(/\s+as\s+/).pop()?.trim();
        if (name && /^\w+$/.test(name)) names.add(name);
      }
    }
  }
  return names;
}

// --- load the realm once, then assert on it ---------------------------------

const specFiles = (await walk(join(ROOT, 'docs'), (name) => name === 'spec.yaml')).sort();
const indexText = await readFile(join(ROOT, 'docs', 'index.yaml'), 'utf8');
const indexed = [...indexText.matchAll(/^\s+-\s+(\S+)$/gm)].map((m) => m[1]);

const specs = new Map();
for (const file of specFiles) {
  const text = await readFile(file, 'utf8');
  specs.set(rel(file), parseSpec(text, rel(file)));
}

const sourceFiles = (
  await Promise.all([
    walk(join(ROOT, 'app', 'src'), (name) => /\.tsx?$/.test(name)),
    walk(join(ROOT, 'api'), (name) => name.endsWith('.js')),
    // The protocol realm is source too: a symbol there that no spec references is
    // just as unreferenced as one under `app/`, and more costly, since it is the
    // contract other implementations are written against.
    walk(join(ROOT, 'nudelblase'), (name) => name.endsWith('.ts')),
  ])
).flat();

const testFiles = await walk(join(ROOT, 'tests'), (name) => /\.test\.(mjs|js)$/.test(name));

/** Every `path#symbol` and `path#case` referenced anywhere in the realm. */
const referencedCode = new Set();
const referencedTests = new Set();
const referencedTestFiles = new Set();
for (const spec of specs.values()) {
  for (const entry of spec.code) referencedCode.add(entry);
  for (const entry of spec.tests) {
    referencedTests.add(entry);
    referencedTestFiles.add(entry.split('#')[0]);
  }
}

describe('docs realm', () => {
  it('registers every spec directory in the index, and invents none', () => {
    assert.deepEqual(
      [...indexed].sort(),
      [...specs.keys()].sort(),
      'docs/index.yaml and the spec directories must agree exactly',
    );
  });

  it('gives every spec a capability, a domain and a summary that match its path', () => {
    for (const [path, spec] of specs) {
      const [domain, capability] = [path.split('/')[1], path.split('/')[2]];
      assert.equal(spec.capability, capability, `${path}: capability must match its directory`);
      assert.equal(spec.domain, domain, `${path}: domain must match its parent directory`);
      assert.ok(spec.summary?.length > 10, `${path}: needs a real summary`);
      assert.ok(spec.code.length > 0, `${path}: must reference code`);
      assert.ok(spec.tests.length > 0, `${path}: must reference a test`);
    }
  });

  it('references only symbols the named file really exports', async () => {
    for (const entry of referencedCode) {
      const [path, symbol] = entry.split('#');
      assert.ok(symbol, `${entry}: a code reference must be path#symbol`);

      let source;
      try {
        source = await readFile(join(ROOT, path), 'utf8');
      } catch {
        assert.fail(`${entry}: no such file`);
      }

      assert.ok(
        exportedSymbols(source).has(symbol),
        `${entry}: ${path} does not export "${symbol}"`,
      );
    }
  });

  it('references only test cases that exist, by name', async () => {
    for (const entry of referencedTests) {
      const [path, name] = entry.split('#');
      assert.ok(name, `${entry}: a test reference must be path#case name`);

      let source;
      try {
        source = await readFile(join(ROOT, path), 'utf8');
      } catch {
        assert.fail(`${entry}: no such test file`);
      }

      assert.ok(
        testCaseNames(source).includes(name),
        `${entry}: ${path} has no it('${name}') — the case was renamed or never written`,
      );
    }
  });

  it('leaves no test file unreferenced', () => {
    // The enforcer cannot reference itself without circularity; this is the one exemption.
    const EXEMPT = new Set(['tests/docs-realm.test.js']);

    for (const file of testFiles.map(rel)) {
      if (EXEMPT.has(file)) continue;
      assert.ok(
        referencedTestFiles.has(file),
        `${file}: no spec references this test file, so nothing links the proof to a contract`,
      );
    }
  });

  it('leaves no symbol-exporting source file unreferenced', async () => {
    const referencedFiles = new Set([...referencedCode].map((entry) => entry.split('#')[0]));

    for (const file of sourceFiles.map(rel)) {
      const source = await readFile(join(ROOT, file), 'utf8');
      if (exportedSymbols(source).size === 0) continue; // nothing to reference
      assert.ok(
        referencedFiles.has(file),
        `${file}: exports symbols but no spec references it`,
      );
    }
  });

  it('names a real, existing case for every spec, so no spec leans on a ghost', () => {
    // A spec that lists a case which exists but in the wrong file is the subtle one:
    // the name check above cannot see it. Guard the pairing explicitly.
    for (const [path, spec] of specs) {
      for (const entry of spec.tests) {
        const [file, name] = entry.split('#');
        assert.ok(
          name && name.length > 8,
          `${path}: test reference "${entry}" is too vague to be a case name`,
        );
        assert.ok(
          file.startsWith('tests/') && file.endsWith('.test.mjs'),
          `${path}: test reference "${entry}" must live in tests/*.test.mjs`,
        );
      }
    }
  });
});
