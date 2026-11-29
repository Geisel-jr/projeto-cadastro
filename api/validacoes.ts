// Validações feitas no servidor. O front também valida, mas a API não pode
// confiar nisso: qualquer pessoa pode chamar a API diretamente.
//
// Cada cadastro é descrito por uma lista de regras { campo, tipo, obrigatorio, ... }.
// Só os campos listados aqui são aceitos e gravados no banco.
import type { ErrosCampos } from './util.ts';

export type TipoCampo = 'texto' | 'email' | 'cpf' | 'cnpj' | 'cep' | 'telefone' | 'uf' | 'inteiro' | 'data';

// Valor de um campo depois de limpo: texto, número (inteiro) ou vazio
export type Valor = string | number | null;

export interface Regra {
  campo: string;
  tipo?: TipoCampo;
  obrigatorio?: boolean;
  max?: number;
  opcoes?: string[];
  validar?: (valor: string) => string | null; // regra extra: devolve a mensagem de erro ou null
}

const apenasDigitos = (valor: unknown): string => String(valor ?? '').replace(/\D/g, '');
const hoje = (): string => new Date().toISOString().slice(0, 10);

function validarCPF(cpf: string): boolean {
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false;
  const calcularDigito = (tamanho: number) => {
    let soma = 0;
    for (let i = 0; i < tamanho; i++) soma += Number(cpf[i]) * (tamanho + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return calcularDigito(9) === Number(cpf[9]) && calcularDigito(10) === Number(cpf[10]);
}

function validarCNPJ(cnpj: string): boolean {
  if (cnpj.length !== 14 || /^(\d)\1+$/.test(cnpj)) return false;
  const calcularDigito = (tamanho: number) => {
    const pesos = tamanho === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const soma = pesos.reduce((acc, peso, i) => acc + Number(cnpj[i]) * peso, 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return calcularDigito(12) === Number(cnpj[12]) && calcularDigito(13) === Number(cnpj[13]);
}

type Normalizacao = 'texto' | 'email' | 'digitos' | 'uf' | 'inteiro';

// Como cada tipo de campo é limpo antes de validar (vazio vira null)
const NORMALIZAR: Record<Normalizacao, (valor: unknown) => Valor> = {
  texto: (v) => String(v ?? '').trim() || null,
  email: (v) => String(v ?? '').trim().toLowerCase() || null,
  digitos: (v) => apenasDigitos(v) || null,
  uf: (v) => String(v ?? '').trim().toUpperCase() || null,
  inteiro: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
};

// Como cada tipo é validado (retorna a mensagem de erro, ou null se estiver ok)
const VALIDAR_TEXTO: Partial<Record<TipoCampo, (valor: string) => string | null>> = {
  email: (v) => (/^\S+@\S+\.\S+$/.test(v) ? null : 'E-mail inválido.'),
  cpf: (v) => (validarCPF(v) ? null : 'CPF inválido.'),
  cnpj: (v) => (validarCNPJ(v) ? null : 'CNPJ inválido.'),
  cep: (v) => (v.length === 8 ? null : 'CEP deve ter 8 dígitos.'),
  telefone: (v) => ([10, 11].includes(v.length) ? null : 'Telefone deve ter DDD + número.'),
  uf: (v) => (/^[A-Z]{2}$/.test(v) ? null : 'UF inválida.'),
  data: (v) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) return 'Data inválida.';
    return v > hoje() ? 'A data não pode ser no futuro.' : null;
  },
};
const validarInteiro = (v: number) => (Number.isInteger(v) && v > 0 ? null : 'Valor inválido.');

const TIPO_NORMALIZACAO: Partial<Record<TipoCampo, Normalizacao>> = {
  email: 'email', cpf: 'digitos', cnpj: 'digitos', cep: 'digitos', telefone: 'digitos', uf: 'uf', inteiro: 'inteiro',
};

// Valida o corpo da requisição de acordo com as regras. Retorna { dados, erros }.
function validar(regras: Regra[], corpo: Record<string, unknown> = {}) {
  const dados: Record<string, Valor> = {};
  const erros: ErrosCampos = {};

  for (const regra of regras) {
    const normalizacao = (regra.tipo && TIPO_NORMALIZACAO[regra.tipo]) || 'texto';
    const valor = NORMALIZAR[normalizacao](corpo[regra.campo]);
    dados[regra.campo] = valor;

    if (valor === null) {
      if (regra.obrigatorio) erros[regra.campo] = 'Campo obrigatório.';
      continue;
    }

    // O inteiro chega aqui como número (pode ser NaN); os outros tipos, como texto
    let erro = typeof valor === 'number'
      ? validarInteiro(valor)
      : (regra.tipo && VALIDAR_TEXTO[regra.tipo]?.(valor)) || null;
    if (!erro && regra.max && String(valor).length > regra.max) erro = `Máximo de ${regra.max} caracteres.`;
    if (!erro && regra.opcoes && !regra.opcoes.includes(String(valor))) erro = 'Opção inválida.';
    if (!erro && regra.validar) erro = regra.validar(String(valor));
    if (erro) erros[regra.campo] = erro;
  }

  return { dados, erros };
}

const ENDERECO: Regra[] = [
  { campo: 'logradouro', max: 200 },
  { campo: 'numero', max: 10 },
  { campo: 'complemento', max: 100 },
  { campo: 'bairro', max: 100 },
  { campo: 'cidade', max: 100 },
  { campo: 'estado', tipo: 'uf' },
];

const REGRAS_EMPRESA: Regra[] = [
  { campo: 'nome', obrigatorio: true, max: 150 },
  { campo: 'nomeFantasia', max: 150 },
  { campo: 'cnpj', tipo: 'cnpj', obrigatorio: true },
  { campo: 'inscricaoEstadual', max: 20 },
  { campo: 'inscricaoMunicipal', max: 20 },
  { campo: 'dataAbertura', tipo: 'data' },
  { campo: 'porte', opcoes: ['MEI', 'ME', 'EPP', 'Médio', 'Grande'] },
  { campo: 'ramoAtividade', max: 150 },
  { campo: 'email', tipo: 'email', obrigatorio: true, max: 150 },
  { campo: 'telefone', tipo: 'telefone', obrigatorio: true },
  { campo: 'celular', tipo: 'telefone' },
  { campo: 'site', max: 200 },
  { campo: 'cep', tipo: 'cep', obrigatorio: true },
  ...ENDERECO,
  { campo: 'observacoes', max: 2000 },
];

const REGRAS_PESSOA: Regra[] = [
  {
    campo: 'nome',
    obrigatorio: true,
    max: 150,
    validar: (v) => (v.split(/\s+/).length < 2 ? 'Informe nome e sobrenome.' : null),
  },
  { campo: 'nomeSocial', max: 150 },
  { campo: 'cpf', tipo: 'cpf', obrigatorio: true },
  { campo: 'rg', max: 20 },
  { campo: 'orgaoEmissor', max: 20 },
  { campo: 'dataNascimento', tipo: 'data', obrigatorio: true },
  { campo: 'sexo', opcoes: ['Feminino', 'Masculino', 'Outro', 'Prefiro não informar'] },
  { campo: 'estadoCivil', opcoes: ['Solteiro(a)', 'Casado(a)', 'União estável', 'Divorciado(a)', 'Viúvo(a)'] },
  { campo: 'email', tipo: 'email', obrigatorio: true, max: 150 },
  { campo: 'telefone', tipo: 'telefone', obrigatorio: true },
  { campo: 'celular', tipo: 'telefone' },
  { campo: 'cep', tipo: 'cep' },
  ...ENDERECO,
  { campo: 'profissao', obrigatorio: true, max: 100 },
  { campo: 'empresaId', tipo: 'inteiro' },
  { campo: 'cargo', max: 100 },
  { campo: 'observacoes', max: 2000 },
];

export { validar, REGRAS_EMPRESA, REGRAS_PESSOA };
