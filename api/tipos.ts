// Tipos das linhas do banco usadas em mais de um arquivo (as colunas vêm das migrations).
// O pg devolve TIMESTAMPTZ como Date, DATE como texto "AAAA-MM-DD" (ver db.ts) e BIGINT como texto.

export type Papel = 'admin' | 'operador';

// Tabela "usuarios" (migrations 004 e 008)
export interface UsuarioBanco {
  id: number;
  nome: string;
  email: string;
  senha_hash: string | null; // nulo = acesso só pelo Google
  google_id: string | null;
  foto_url: string | null;
  papel: Papel;
  ativo: boolean;
  demo: boolean;
  deve_trocar_senha: boolean;
  ultimo_login_em: Date | null;
  criado_em: Date;
  atualizado_em: Date | null;
}

// Quem recebe um e-mail: basta o nome e o endereço
export interface Destinatario {
  nome: string;
  email: string;
}

// Documento vencido ou a vencer (documentos.ts -> buscarVencimentos), já em camelCase
export interface Vencimento {
  id: number;
  empresaId: number;
  tipo: string;
  descricao: string | null;
  validade: string;
  nomeArquivo: string;
  empresaNome: string;
  diasRestantes: number;
}

// Empresa como a API devolve (camelCase). Campos opcionais do cadastro podem ser nulos.
export interface Empresa {
  id: number;
  nome: string;
  nomeFantasia: string | null;
  cnpj: string;
  inscricaoEstadual: string | null;
  inscricaoMunicipal: string | null;
  dataAbertura: string | null;
  porte: string | null;
  ramoAtividade: string | null;
  email: string;
  telefone: string;
  celular: string | null;
  site: string | null;
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  cidade: string | null;
  estado: string | null;
  excluidoEm: Date | null;
}
