// Confere se a documentação da API (Swagger) acompanha o código.
// Rodar com: npm test (dentro da pasta api)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import especificacao from '../openapi.ts';
import { REGRAS_EMPRESA, REGRAS_PESSOA } from '../validacoes.ts';

// A especificação é um objeto grande e solto; o teste lê só estes pedaços dela
interface Especificacao {
  components: Record<'schemas' | 'responses', Record<string, { properties: object; required: string[] }>>;
  paths: Record<string, Record<string, { security?: unknown[] }>>;
  security: unknown[];
}
const spec = especificacao as unknown as Especificacao;

test('a documentação descreve todos os campos de empresa e pessoa', () => {
  const { Empresa, Pessoa } = spec.components.schemas;
  assert.deepEqual(Object.keys(Empresa.properties), REGRAS_EMPRESA.map((r) => r.campo));
  assert.deepEqual(Object.keys(Pessoa.properties), REGRAS_PESSOA.map((r) => r.campo));
  assert.ok(Empresa.required.includes('cnpj'));
  assert.ok(Pessoa.required.includes('cpf'));
});

test('toda referência da documentação aponta para algo que existe', () => {
  const texto = JSON.stringify(especificacao);
  for (const [, tipo, nome] of texto.matchAll(/"#\/components\/(schemas|responses)\/([^"]+)"/g)) {
    assert.ok(spec.components[tipo as 'schemas' | 'responses'][nome], `referência quebrada: ${tipo}/${nome}`);
  }
});

test('rotas de login são públicas e o resto exige token', () => {
  assert.deepEqual(spec.paths['/auth/login'].post.security, []);
  assert.equal(spec.paths['/empresas'].get.security, undefined); // usa o padrão (bearer)
  assert.deepEqual(spec.security, [{ bearer: [] }]);
});
