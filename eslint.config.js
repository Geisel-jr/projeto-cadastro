// Regras do ESLint para o front-end (React no navegador). Rodar com: npm run lint
// A API tem a configuração dela em api/eslint.config.mjs.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['dist', 'build', 'api', 'backup', 'backups', 'postman'] },
  js.configs.recommended,
  {
    files: ['src/**/*.{js,jsx}', 'vite.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // As duas regras clássicas dos hooks. As outras do plugin são para o React Compiler, que o
      // projeto não usa (elas reclamam de padrões comuns, como carregar dados num useEffect).
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      // Componentes (Maiúscula) usados só no JSX não contam como "sem uso" sem o plugin do React
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // "!= null" é proposital: pega null e undefined de uma vez
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'prefer-const': 'error',
    },
  },
  {
    files: ['src/**/*.test.{js,jsx}', 'src/setupTests.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.vitest } },
  },
];
