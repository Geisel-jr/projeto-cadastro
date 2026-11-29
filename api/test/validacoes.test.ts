// Testes das validações do servidor (validacoes.ts): CPF, CNPJ, e-mail, telefone, CEP, datas
// e as regras dos cadastros de empresa e pessoa. Rodar com: npm test (dentro da pasta api)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validar, REGRAS_EMPRESA, REGRAS_PESSOA } from '../validacoes.ts';

// Empresa e pessoa com todos os campos obrigatórios certos (cada teste muda só o que precisa)
const EMPRESA = {
  nome: 'Padaria São João Ltda',
  cnpj: '11.222.333/0001-81',
  email: 'contato@padaria.com',
  telefone: '(11) 3333-4444',
  cep: '01001-000',
};
const PESSOA = {
  nome: 'Maria da Silva',
  cpf: '529.982.247-25',
  email: 'maria@email.com',
  telefone: '(92) 98888-7777',
  dataNascimento: '1990-05-10',
  profissao: 'Analista',
};

const errosEmpresa = (mudancas: Record<string, unknown>) => validar(REGRAS_EMPRESA, { ...EMPRESA, ...mudancas }).erros;
const errosPessoa = (mudancas: Record<string, unknown>) => validar(REGRAS_PESSOA, { ...PESSOA, ...mudancas }).erros;

describe('cadastro válido', () => {
  test('empresa com os campos obrigatórios passa sem erros', () => {
    assert.deepEqual(validar(REGRAS_EMPRESA, EMPRESA).erros, {});
  });

  test('pessoa com os campos obrigatórios passa sem erros', () => {
    assert.deepEqual(validar(REGRAS_PESSOA, PESSOA).erros, {});
  });

  test('corpo vazio aponta todos os obrigatórios', () => {
    const { erros } = validar(REGRAS_EMPRESA, {});
    assert.deepEqual(Object.keys(erros).sort(), ['cep', 'cnpj', 'email', 'nome', 'telefone']);
    assert.ok(Object.values(erros).every((m) => m === 'Campo obrigatório.'));
  });

  test('sem corpo nenhum (undefined) não quebra', () => {
    assert.equal(validar(REGRAS_PESSOA).erros.cpf, 'Campo obrigatório.');
  });
});

describe('limpeza dos dados antes de gravar', () => {
  test('CPF, CNPJ, telefone e CEP são gravados só com os números', () => {
    const empresa = validar(REGRAS_EMPRESA, EMPRESA).dados;
    assert.equal(empresa.cnpj, '11222333000181');
    assert.equal(empresa.telefone, '1133334444');
    assert.equal(empresa.cep, '01001000');
    assert.equal(validar(REGRAS_PESSOA, PESSOA).dados.cpf, '52998224725');
  });

  test('e-mail vai para minúsculas, UF para maiúsculas e o texto perde os espaços das pontas', () => {
    const { dados } = validar(REGRAS_EMPRESA, { ...EMPRESA, email: '  Contato@Padaria.COM ', estado: 'am', nome: '  Padaria  ' });
    assert.equal(dados.email, 'contato@padaria.com');
    assert.equal(dados.estado, 'AM');
    assert.equal(dados.nome, 'Padaria');
  });

  test('campo opcional vazio vira null', () => {
    const { dados } = validar(REGRAS_EMPRESA, { ...EMPRESA, nomeFantasia: '   ', celular: '' });
    assert.equal(dados.nomeFantasia, null);
    assert.equal(dados.celular, null);
  });

  test('campos que não estão nas regras são ignorados (ninguém grava coluna extra pela API)', () => {
    const { dados } = validar(REGRAS_EMPRESA, { ...EMPRESA, id: 999, excluidoEm: '2020-01-01', papel: 'admin' });
    assert.equal('id' in dados, false);
    assert.equal('excluidoEm' in dados, false);
    assert.equal('papel' in dados, false);
  });
});

describe('CPF', () => {
  test('aceita CPF válido com ou sem pontuação', () => {
    assert.equal(errosPessoa({ cpf: '52998224725' }).cpf, undefined);
    assert.equal(errosPessoa({ cpf: '123.456.789-09' }).cpf, undefined);
  });

  test('recusa dígito verificador errado', () => {
    assert.equal(errosPessoa({ cpf: '529.982.247-24' }).cpf, 'CPF inválido.');
    assert.equal(errosPessoa({ cpf: '123.456.789-00' }).cpf, 'CPF inválido.');
  });

  test('recusa todos os dígitos iguais (passam na conta, mas não existem)', () => {
    assert.equal(errosPessoa({ cpf: '111.111.111-11' }).cpf, 'CPF inválido.');
    assert.equal(errosPessoa({ cpf: '00000000000' }).cpf, 'CPF inválido.');
  });

  test('recusa tamanho errado', () => {
    assert.equal(errosPessoa({ cpf: '5299822472' }).cpf, 'CPF inválido.');
    assert.equal(errosPessoa({ cpf: '529982247250' }).cpf, 'CPF inválido.');
  });
});

describe('CNPJ', () => {
  test('aceita CNPJ válido com ou sem pontuação', () => {
    assert.equal(errosEmpresa({ cnpj: '11222333000181' }).cnpj, undefined);
    assert.equal(errosEmpresa({ cnpj: '11.444.777/0001-61' }).cnpj, undefined);
  });

  test('recusa dígito verificador errado', () => {
    assert.equal(errosEmpresa({ cnpj: '11.222.333/0001-82' }).cnpj, 'CNPJ inválido.');
    assert.equal(errosEmpresa({ cnpj: '11.222.333/0001-91' }).cnpj, 'CNPJ inválido.');
  });

  test('recusa todos os dígitos iguais e tamanho errado', () => {
    assert.equal(errosEmpresa({ cnpj: '00.000.000/0000-00' }).cnpj, 'CNPJ inválido.');
    assert.equal(errosEmpresa({ cnpj: '1122233300018' }).cnpj, 'CNPJ inválido.');
  });
});

describe('contato e endereço', () => {
  test('e-mail precisa de @ e domínio', () => {
    assert.equal(errosEmpresa({ email: 'contato.padaria.com' }).email, 'E-mail inválido.');
    assert.equal(errosEmpresa({ email: 'contato@padaria' }).email, 'E-mail inválido.');
    assert.equal(errosEmpresa({ email: 'contato @padaria.com' }).email, 'E-mail inválido.');
  });

  test('telefone aceita fixo (10 números) e celular (11), com DDD', () => {
    assert.equal(errosEmpresa({ telefone: '1133334444' }).telefone, undefined);
    assert.equal(errosEmpresa({ telefone: '(92) 98888-7777' }).telefone, undefined);
    assert.equal(errosEmpresa({ telefone: '3333-4444' }).telefone, 'Telefone deve ter DDD + número.');
    assert.equal(errosEmpresa({ celular: '929888877770' }).celular, 'Telefone deve ter DDD + número.');
  });

  test('CEP precisa de 8 números', () => {
    assert.equal(errosEmpresa({ cep: '69005-01' }).cep, 'CEP deve ter 8 dígitos.');
    assert.equal(errosEmpresa({ cep: '69005010' }).cep, undefined);
  });

  test('UF precisa ser a sigla de 2 letras', () => {
    assert.equal(errosEmpresa({ estado: 'Amazonas' }).estado, 'UF inválida.');
    assert.equal(errosEmpresa({ estado: 'A1' }).estado, 'UF inválida.');
    assert.equal(errosEmpresa({ estado: 'AM' }).estado, undefined);
  });
});

describe('datas', () => {
  test('data no formato errado ou que não existe é recusada', () => {
    assert.equal(errosPessoa({ dataNascimento: '10/05/1990' }).dataNascimento, 'Data inválida.');
    assert.equal(errosPessoa({ dataNascimento: '1990-13-40' }).dataNascimento, 'Data inválida.');
  });

  test('data no futuro é recusada', () => {
    const amanha = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    assert.equal(errosPessoa({ dataNascimento: amanha }).dataNascimento, 'A data não pode ser no futuro.');
    assert.equal(errosEmpresa({ dataAbertura: amanha }).dataAbertura, 'A data não pode ser no futuro.');
  });

  test('data de hoje e do passado são aceitas', () => {
    assert.equal(errosEmpresa({ dataAbertura: '2001-01-01' }).dataAbertura, undefined);
  });
});

describe('regras específicas', () => {
  test('pessoa precisa de nome e sobrenome', () => {
    assert.equal(errosPessoa({ nome: 'Maria' }).nome, 'Informe nome e sobrenome.');
    assert.equal(errosPessoa({ nome: '  Maria   Silva ' }).nome, undefined);
  });

  test('opções fora da lista são recusadas', () => {
    assert.equal(errosEmpresa({ porte: 'Gigante' }).porte, 'Opção inválida.');
    assert.equal(errosEmpresa({ porte: 'EPP' }).porte, undefined);
    assert.equal(errosPessoa({ estadoCivil: 'Enrolado(a)' }).estadoCivil, 'Opção inválida.');
  });

  test('texto acima do limite é recusado', () => {
    assert.equal(errosEmpresa({ nome: 'x'.repeat(151) }).nome, 'Máximo de 150 caracteres.');
    assert.equal(errosEmpresa({ nome: 'x'.repeat(150) }).nome, undefined);
  });

  test('empresa vinculada à pessoa precisa ser um id inteiro positivo', () => {
    assert.equal(errosPessoa({ empresaId: 'abc' }).empresaId, 'Valor inválido.');
    assert.equal(errosPessoa({ empresaId: -3 }).empresaId, 'Valor inválido.');
    assert.equal(errosPessoa({ empresaId: 1.5 }).empresaId, 'Valor inválido.');
    const { dados, erros } = validar(REGRAS_PESSOA, { ...PESSOA, empresaId: '7' });
    assert.equal(erros.empresaId, undefined);
    assert.equal(dados.empresaId, 7);
  });
});
