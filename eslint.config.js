import js from '@eslint/js';
import globals from 'globals';

const STRICT = {
  'no-unused-vars': ['error', {
    argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'all', caughtErrorsIgnorePattern: '^_',
  }],
  eqeqeq: ['error', 'always'],
  complexity: ['warn', 10],
  'max-depth': ['warn', 4],
  // Five covers negamax (position, depth, alpha, beta, ply) and ray walks; more wants an options object.
  'max-params': ['warn', 5],
  'max-lines-per-function': ['warn', { max: 70, skipBlankLines: true, skipComments: true }],
  // A regular expression cannot be broken without changing what it says, so a line holding nothing else (a lone
  // literal, or one constant set to it) may run long; any other line wraps, URLs and the prose around a regex too.
  'max-len': ['warn', { code: 120, ignorePattern: String.raw`^\s*(?:(?:export )?const \w+ = )?/.+/[dgimsuyv]*[,;]?$` }],
  'no-var': 'error',
  'prefer-const': 'error',
  'no-shadow': 'error',
  'no-implicit-coercion': ['error', { allow: ['!!', '+'] }],
  'no-param-reassign': 'error',
  'no-throw-literal': 'error',
  'no-promise-executor-return': 'error',
  'no-unmodified-loop-condition': 'error',
  'no-unreachable-loop': 'error',
  'no-useless-concat': 'error',
  'no-useless-return': 'error',
  'no-else-return': 'error',
  'no-lonely-if': 'error',
  'object-shorthand': 'error',
  'prefer-template': 'error',
  curly: ['error', 'multi-line'],
  'dot-notation': 'error',
  'no-console': 'off',
};

// Tests describe behaviour in tables and long scenarios; the size limits are for production code.
const TEST_RELAXED = { 'max-lines-per-function': 'off', complexity: 'off', 'max-params': 'off' };

export default [
  {
    ignores: [
      'node_modules/', 'dist/', 'build/', 'coverage/', 'reports/', '.stryker-tmp/', 'android/', 'ios/',
      'ports/', 'native/',
    ],
  },
  js.configs.recommended,
  { linterOptions: { reportUnusedDisableDirectives: 'error' }, rules: STRICT },
  { files: ['src/**/*.js'], languageOptions: { globals: globals.browser } },
  { files: ['src/aiWorker.js'], languageOptions: { globals: globals.worker } },
  {
    files: ['server/**/*.js', 'scripts/**/*.mjs', 'vite.config.js', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['test/**/*.js', 'evals/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: TEST_RELAXED,
  },
];
