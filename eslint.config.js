import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Packages are used through their entry points (`src/index.ts`), never through their other source files. */
const DEEP_IMPORTS = {
  regex: '^(@voxlet/[^/]+|(\\.\\./)+(packages/)?(core|node-files|ui))/src(?!/index\\.ts$)(/|$)',
  message: "Import from the package's entry point (@voxlet/core, @voxlet/node-files, @voxlet/ui).",
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/.types/**',
      '**/.types-test/**',
      '.types-e2e/**',
      '.e2e-data/**',
      '.e2e-results/**',
      '.e2e-report/**',
      '.e2e-soak/**',
      '**/node_modules/**',
      'apps/desktop/src-tauri/target/**',
      'apps/desktop/src-tauri/gen/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-imports': ['error', { patterns: [DEEP_IMPORTS] }],
    },
  },
  {
    // Typed rules: every promise is handled, and a switch over a union names every case.
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/*/src/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: false },
      ],
    },
  },
  {
    // Run in the page, before its own scripts.
    files: ['e2e/quiet.js', 'apps/desktop/src-tauri/src/*.js'],
    languageOptions: {
      globals: {
        __HOST__: 'readonly',
        Element: 'readonly',
        HTMLInputElement: 'readonly',
        TextDecoder: 'readonly',
        TextEncoder: 'readonly',
        addEventListener: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
        getComputedStyle: 'readonly',
        getSelection: 'readonly',
        localStorage: 'readonly',
        document: 'readonly',
        open: 'readonly',
        performance: 'readonly',
        setTimeout: 'readonly',
        AudioContext: 'readonly',
        DOMException: 'readonly',
        HTMLMediaElement: 'readonly',
        MediaDevices: 'readonly',
      },
    },
  },
  {
    // Build scripts and the checks' stand-in tools run in Node.
    files: ['**/scripts/**/*.mjs', 'apps/cli/bin/*.mjs', 'test/fake-whisper/*.mjs'],
    languageOptions: { globals: { URL: 'readonly', console: 'readonly', process: 'readonly' } },
  },
  {
    // The engine must stay portable: browser, worker, Node, web view. Its tests run in Node.
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', 'window', 'document', 'navigator', 'localStorage', 'process'],
      'no-restricted-imports': [
        'error',
        { patterns: [DEEP_IMPORTS, { group: ['node:*', 'preact', 'preact/*', '@preact/*'] }] },
      ],
    },
  },
);
