// Regras do ESLint para a API (TypeScript rodando direto no Node). Rodar com: npm run lint
// Os tipos em si quem confere é o TypeScript (npm run tipos); o ESLint cuida do estilo e de erros comuns.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      // Variável sem uso é erro, menos as que começam com _ (ex.: parâmetro obrigatório do Express)
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Tipos importados sempre com "import type" (o Node apaga essas linhas antes de rodar)
      '@typescript-eslint/consistent-type-imports': 'error',
      // "!= null" é proposital: pega null e undefined de uma vez
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  {
    // express.d.ts acrescenta campos na Request do Express: é o jeito oficial de fazer isso
    files: ['express.d.ts'],
    rules: { '@typescript-eslint/no-namespace': 'off' },
  },
);
