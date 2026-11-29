// Testes das funções auxiliares (util.ts): conversão de nomes, transação, auditoria,
// leitura de id e motivo, e máscara de e-mail. Rodar com: npm test (dentro da pasta api)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import {
  paraSnake, linhaParaObjeto, emTransacao, registrarAuditoria, lerId, lerMotivo, mascararEmail, ErroHttp,
} from '../util.ts';

// Banco de mentira: guarda as queries que recebeu, sem precisar de PostgreSQL
// ("as unknown as": o falso só tem o que o util.ts usa, não a interface inteira do pg)
function bancoFalso() {
  const queries: { sql: string; valores?: unknown[] }[] = [];
  const cliente = {
    query: async (sql: string, valores?: unknown[]) => { queries.push({ sql, valores }); return { rows: [] }; },
    liberado: false,
    release() { this.liberado = true; },
  };
  return {
    queries,
    cliente,
    db: cliente as unknown as PoolClient,
    pool: { connect: async () => cliente } as unknown as Pool,
  };
}

describe('nomes de colunas', () => {
  test('camelCase da API vira snake_case do banco', () => {
    assert.equal(paraSnake('nomeFantasia'), 'nome_fantasia');
    assert.equal(paraSnake('dataDeAbertura'), 'data_de_abertura');
    assert.equal(paraSnake('nome'), 'nome');
  });

  test('linha do banco vira objeto da API', () => {
    assert.deepEqual(
      linhaParaObjeto({ id: 1, nome_fantasia: 'Padaria', criado_em: null }),
      { id: 1, nomeFantasia: 'Padaria', criadoEm: null }
    );
  });
});

describe('transação', () => {
  test('quando tudo dá certo: BEGIN, as queries, COMMIT e devolve o resultado', async () => {
    const { queries, cliente, pool } = bancoFalso();
    const resultado = await emTransacao(pool, async (db) => {
      await db.query('INSERT 1');
      return 'ok';
    });
    assert.equal(resultado, 'ok');
    assert.deepEqual(queries.map((q) => q.sql), ['BEGIN', 'INSERT 1', 'COMMIT']);
    assert.equal(cliente.liberado, true);
  });

  test('quando algo falha: ROLLBACK, a conexão volta para o pool e o erro sobe', async () => {
    const { queries, cliente, pool } = bancoFalso();
    await assert.rejects(
      emTransacao(pool, async (db) => {
        await db.query('INSERT 1');
        throw new Error('falhou no meio');
      }),
      /falhou no meio/
    );
    assert.deepEqual(queries.map((q) => q.sql), ['BEGIN', 'INSERT 1', 'ROLLBACK']);
    assert.equal(cliente.liberado, true);
  });
});

describe('auditoria', () => {
  test('grava quem fez, o IP e os dados de antes e depois em JSON', async () => {
    const { queries, db } = bancoFalso();
    const req = { usuario: 'Ana', usuarioId: 7, ipOrigem: '10.0.0.1' };
    await registrarAuditoria(db, req, {
      entidade: 'empresas', registroId: 3, acao: 'EDICAO', antes: { nome: 'A' }, depois: { nome: 'B' },
    });
    assert.match(queries[0].sql, /INSERT INTO auditoria/);
    assert.deepEqual(queries[0].valores, ['empresas', 3, 'EDICAO', 'Ana', 7, '10.0.0.1', '{"nome":"A"}', '{"nome":"B"}', null]);
  });

  test('criação não tem "antes" e exclusão guarda o motivo', async () => {
    const { queries, db } = bancoFalso();
    const req = { usuario: 'Ana', ipOrigem: '10.0.0.1' };
    await registrarAuditoria(db, req, { entidade: 'pessoas', registroId: 9, acao: 'EXCLUSAO', motivo: 'Duplicada' });
    const valores = queries[0].valores ?? [];
    assert.equal(valores[4], null); // sem usuarioId
    assert.equal(valores[6], null); // sem dados anteriores
    assert.equal(valores[8], 'Duplicada');
  });
});

describe('leitura de id da URL', () => {
  test('aceita inteiro positivo', () => {
    assert.equal(lerId('42'), 42);
  });

  test('recusa zero, negativo, decimal e texto com 400', () => {
    for (const valor of ['0', '-1', '1.5', 'abc', '', undefined, '1; DROP TABLE empresas']) {
      assert.throws(() => lerId(valor), (erro: unknown) => erro instanceof ErroHttp && erro.status === 400, `deveria recusar ${valor}`);
    }
  });
});

describe('motivo de exclusão', () => {
  test('devolve o motivo sem espaços nas pontas', () => {
    assert.equal(lerMotivo({ motivo: '  Cadastro duplicado ' }), 'Cadastro duplicado');
  });

  test('menos de 3 caracteres (ou sem corpo) é recusado com 400 e aponta o campo', () => {
    for (const corpo of [{ motivo: 'ab' }, { motivo: '   ' }, {}, undefined]) {
      assert.throws(() => lerMotivo(corpo), (erro: unknown) => erro instanceof ErroHttp && erro.status === 400 && 'motivo' in (erro.erros ?? {}));
    }
  });

  test('mais de 500 caracteres é recusado', () => {
    assert.throws(() => lerMotivo({ motivo: 'x'.repeat(501) }), /Motivo muito longo/);
    assert.equal(lerMotivo({ motivo: 'x'.repeat(500) }).length, 500);
  });
});

test('máscara de e-mail mostra só o começo do nome e o domínio', () => {
  assert.equal(mascararEmail('fulano@empresa.com'), 'fu***@empresa.com');
  assert.equal(mascararEmail('a@b.com'), 'a***@b.com');
});
