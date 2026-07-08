// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    // Global ignores. Anything generated, vendored, or sensitive.
    ignores: [
      'node_modules/**',
      'dist/**',
      'coverage/**',
      '.mesh/**',
      'testMesh/**',
      'tenantFiles/**',
      'tempfiles/**',
      'mesh-artifact/**',
      'meshes/**',
      '.wrangler/**',
      'package-lock.json',
      '*-Dish.json',
      // k6 test script targets the k6 runtime (ESM imports of `k6/*` modules)
      // and isn't part of the mesh project.
      'k6Tests.js',
    ],
  },

  // Base JS recommended rules apply everywhere we lint.
  js.configs.recommended,

  // TypeScript files: type-aware rules.
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ['src/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
  })),
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      parserOptions: {
        // Explicit project list because there is no root tsconfig.json
        // (intentionally avoided so the mesh CLI's internal tsc doesn't
        // auto-discover our config). typescript-eslint's projectService
        // would not find our scoped configs otherwise.
        project: ['./tsconfig.test.json', './scripts/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // We intentionally allow `any` for now (typed migration is incremental);
      // surface uses as warnings rather than errors so they show up in the IDE
      // without blocking lint.
      '@typescript-eslint/no-explicit-any': 'warn',
      // Allow `_unused` style argument names (matches resolver signatures).
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // The recursion in build.ts/scripts trips this; not worth fighting.
      '@typescript-eslint/no-misused-promises': 'off',
      // Allow `unknown`-cast assertions (used for narrowing fetch responses).
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
    },
  },

  // Plain JS files left over from the original starter (no type info available).
  {
    files: ['*.js', '*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        module: 'readonly',
        require: 'readonly',
        process: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },

  // Disable stylistic rules that conflict with Prettier. Must come last.
  prettier,
);
