// Testes das máscaras e formatações do front (formatadores.js) que o App.test.jsx não cobre.
// Rodar com: npm test
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  apenasDigitos, calcularIdade, diasAte, formatarData, formatarTamanho, iniciais,
  mascaraCEP, mascaraTelefone, validarTelefone,
} from './formatadores';

describe('máscaras', () => {
  test('apenasDigitos tira tudo que não é número', () => {
    expect(apenasDigitos('(92) 98888-7777')).toBe('92988887777');
    expect(apenasDigitos()).toBe('');
  });

  test('telefone fixo e celular, conforme a pessoa digita', () => {
    expect(mascaraTelefone('92')).toBe('92');
    expect(mascaraTelefone('9233')).toBe('(92) 33');
    expect(mascaraTelefone('9233334444')).toBe('(92) 3333-4444');
    expect(mascaraTelefone('92988887777')).toBe('(92) 98888-7777');
    expect(mascaraTelefone('929888877771234')).toBe('(92) 98888-7777'); // corta o excesso
  });

  test('CEP com hífen depois do quinto número', () => {
    expect(mascaraCEP('69005')).toBe('69005');
    expect(mascaraCEP('69005010')).toBe('69005-010');
    expect(mascaraCEP('69005-0109999')).toBe('69005-010');
  });

  test('telefone válido tem DDD + 8 ou 9 números', () => {
    expect(validarTelefone('(92) 3333-4444')).toBe(true);
    expect(validarTelefone('(92) 98888-7777')).toBe(true);
    expect(validarTelefone('3333-4444')).toBe(false);
  });
});

describe('datas', () => {
  // Data fixa para os testes não dependerem do dia em que rodam
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 20, 10, 0)); // 20/11/2026
  });
  afterEach(() => vi.useRealTimers());

  test('formatarData aceita data simples e data com horário', () => {
    expect(formatarData('2000-05-20')).toBe('20/05/2000');
    expect(formatarData('2000-05-20T03:00:00.000Z')).toBe('20/05/2000');
    expect(formatarData(null)).toBe('—');
  });

  test('idade só conta o ano depois do aniversário', () => {
    expect(calcularIdade('2000-11-20')).toBe(26); // aniversário hoje
    expect(calcularIdade('2000-11-21')).toBe(25); // amanhã
    expect(calcularIdade('2000-01-01')).toBe(26);
    expect(calcularIdade('')).toBe(null);
  });

  test('dias até o vencimento: positivo no futuro, zero hoje, negativo se já venceu', () => {
    expect(diasAte('2026-11-30')).toBe(10);
    expect(diasAte('2026-11-20')).toBe(0);
    expect(diasAte('2026-11-17')).toBe(-3);
    expect(diasAte(null)).toBe(null);
  });
});

describe('textos', () => {
  test('tamanho de arquivo em B, KB e MB', () => {
    expect(formatarTamanho(0)).toBe('0 B');
    expect(formatarTamanho(512)).toBe('512 B');
    expect(formatarTamanho(1536)).toBe('1,5 KB');
    expect(formatarTamanho(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatarTamanho(null)).toBe('—');
  });

  test('iniciais do avatar: primeira e última palavra do nome', () => {
    expect(iniciais('Maria da Silva')).toBe('MS');
    expect(iniciais('  ana  ')).toBe('A');
    expect(iniciais('')).toBe('?');
  });
});
