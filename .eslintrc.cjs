module.exports = {
  root: true,
  env: {
    node: true,
    es2022: true,
  },
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'script',
  },
  ignorePatterns: ["public/*"],
  extends: [
    'eslint:recommended'
  ],
  rules: {
    'no-unused-vars': ['warn', { args: 'none', ignoreRestSiblings: true }],
    'no-undef': 'error',
    'no-console': 'off',
    'prefer-const': 'warn',
    'eqeqeq': ['warn', 'smart'],
    'no-var': 'warn',
    // Control characters in regexes are deliberate: sanitisers strip them.
    'no-control-regex': 'off',
    // A needless escape matches the same text; report it, do not fail on it.
    'no-useless-escape': 'warn',
    'no-empty': ['error', { allowEmptyCatch: true }],
  }
};
