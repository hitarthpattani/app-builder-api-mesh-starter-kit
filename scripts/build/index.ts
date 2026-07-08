#!/usr/bin/env tsx
import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

// Entry points are auto-discovered: every .ts file under these directories
// becomes its own self-contained bundled .js file in dist/. Place shared
// helpers outside these directories (e.g. src/lib/) to avoid them being
// treated as entry points; they will still be bundled when imported.
const ENTRY_DIRS = ['resolvers', 'hooks'] as const;

const watch = process.argv.includes('--watch');

function rmDist(): void {
  fs.rmSync(DIST, { recursive: true, force: true });
}

/**
 * An entry point is either:
 *   - a top-level `.ts` file directly inside an ENTRY_DIRS subtree (e.g.
 *     `resolvers/foo.ts`), or
 *   - an `index.ts` nested in a subdirectory (e.g.
 *     `hooks/beforeAll/foo/index.ts`).
 * Any other `.ts` file inside an `index.ts` directory is treated as a helper
 * and inlined when imported.
 */
function findEntries(): string[] {
  const entries: string[] = [];
  const walk = (rel: string, depth: number): void => {
    const abs = path.join(SRC, rel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(childRel, depth + 1);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        const isIndex = entry.name === 'index.ts';
        // Only files directly under the registered category directories
        // (depth === 0 inside the walk) or `index.ts` files in any nested
        // directory count as entry points. Everything else is a helper.
        if (depth === 0 || isIndex) {
          entries.push(childRel);
        }
      }
    }
  };
  for (const dir of ENTRY_DIRS) walk(dir, 0);
  return entries;
}

/**
 * Walks the dist directory and strips any surviving JSDoc blocks (`/** ... *\/`)
 * from emitted `.js` files. esbuild drops most comments by default but
 * preserves a few attached to object-literal properties; this guarantees the
 * shipped artefacts contain none of the source-level documentation.
 */
function stripDocBlocks(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      stripDocBlocks(abs);
    } else if (entry.name.endsWith('.js')) {
      const original = fs.readFileSync(abs, 'utf8');
      const cleaned = original
        .replace(/^[ \t]*\/\*\*[\s\S]*?\*\/[ \t]*\r?\n/gm, '')
        .replace(/\/\*\*[\s\S]*?\*\//g, '');
      if (cleaned !== original) fs.writeFileSync(abs, cleaned);
    }
  }
}

function copyGraphqlFiles(dir: string = ''): void {
  const absDir = path.join(SRC, dir);
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = dir ? path.join(dir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      copyGraphqlFiles(rel);
    } else if (entry.name.endsWith('.graphql')) {
      const from = path.join(SRC, rel);
      const to = path.join(DIST, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

async function build(): Promise<void> {
  rmDist();

  const entries = findEntries();
  if (entries.length === 0) {
    console.warn('[build] no entry points found under src/{' + ENTRY_DIRS.join(',') + '}');
  } else {
    console.log('[build] entry points:\n  - ' + entries.join('\n  - '));
  }

  const buildOptions: esbuild.BuildOptions = {
    entryPoints: entries.map((e) => path.join(SRC, e)),
    outdir: DIST,
    outbase: SRC,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    sourcemap: false,
    logLevel: 'info',
    legalComments: 'none',
    outExtension: { '.js': '.js' },
  };

  if (watch) {
    const ctx = await esbuild.context(buildOptions);
    await ctx.watch();
    copyGraphqlFiles();
    stripDocBlocks(DIST);
    console.log('[build] watching for changes...');
  } else {
    await esbuild.build(buildOptions);
    copyGraphqlFiles();
    stripDocBlocks(DIST);
    console.log('[build] done');
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
