// Funções auxiliares usadas em toda a API.
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';

// Quem roda queries: o pool (fora de transação) ou um cliente dentro de uma transação
export type Banco = Pool | PoolClient;

// Linha vinda do banco ou objeto da API: chaves de texto, valores de qualquer tipo de coluna
export type Registro = Record<string, unknown>;

// Mensagens de erro por campo do formulário: { cnpj: 'CNPJ inválido.' }
export type ErrosCampos = Record<string, string>;

// "nomeFantasia" -> "nome_fantasia"
const paraSnake = (texto: string): string => texto.replace(/[A-Z]/g, (letra) => `_${letra.toLowerCase()}`);

// "nome_fantasia" -> "nomeFantasia"
const paraCamel = (texto: string): string => texto.replace(/_([a-z])/g, (_, letra: string) => letra.toUpperCase());

// Converte uma linha do banco (snake_case) em objeto da API (camelCase)
const linhaParaObjeto = <T = Registro>(linha: Registro): T =>
  Object.fromEntries(Object.entries(linha).map(([chave, valor]) => [paraCamel(chave), valor])) as T;

// Executa várias queries como uma única operação: ou tudo é salvo, ou nada é.
async function emTransacao<T>(pool: Pool, funcao: (db: PoolClient) => Promise<T>): Promise<T> {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await funcao(cliente);
    await cliente.query('COMMIT');
    return resultado;
  } catch (erro) {
    await cliente.query('ROLLBACK');
    throw erro;
  } finally {
    cliente.release();
  }
}

export interface DadosAuditoria {
  entidade: string;
  registroId: number;
  acao: string;
  antes?: unknown;
  depois?: unknown;
  motivo?: string | null;
  usuario?: string | null;
  usuarioId?: number | null;
}

// Grava uma ação na tabela de auditoria (deve rodar dentro da mesma transação da alteração).
// Quem fez vem do usuário autenticado (req.usuario / req.usuarioId), salvo quando informado.
const registrarAuditoria = (db: Banco, req: Pick<Request, 'ipOrigem' | 'usuario' | 'usuarioId'>, {
  entidade, registroId, acao, antes = null, depois = null, motivo = null,
  usuario = req.usuario, usuarioId = req.usuarioId ?? null,
}: DadosAuditoria) =>
  db.query(
    `INSERT INTO auditoria (entidade, registro_id, acao, usuario, usuario_id, ip, dados_anteriores, dados_novos, motivo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [entidade, registroId, acao, usuario, usuarioId, req.ipOrigem,
      antes && JSON.stringify(antes), depois && JSON.stringify(depois), motivo]
  );

// Texto de um erro capturado. No TypeScript o catch recebe "unknown": o que foi lançado
// pode não ser um Error (alguém pode dar throw numa string, por exemplo).
const mensagemDoErro = (erro: unknown): string => (erro instanceof Error ? erro.message : String(erro));

// Erro com status HTTP, tratado pelo middleware de erros do app.ts
class ErroHttp extends Error {
  status: number;
  erros: ErrosCampos | undefined;

  constructor(status: number, mensagem: string, erros?: ErrosCampos) {
    super(mensagem);
    this.status = status;
    this.erros = erros;
  }
}

// ID numérico vindo da URL (ex: req.params.id)
function lerId(valor: unknown): number {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) throw new ErroHttp(400, 'ID inválido.');
  return id;
}

// "fulano@empresa.com" -> "fu***@empresa.com" (confirma a conta sem expor o e-mail inteiro)
const mascararEmail = (email: string): string => {
  const [nome, dominio] = email.split('@');
  return `${nome.slice(0, 2)}***@${dominio}`;
};

// Motivo obrigatório de exclusões e remoções (3 a 500 caracteres)
function lerMotivo(corpo: unknown): string {
  const motivo = String((corpo as { motivo?: unknown } | undefined)?.motivo ?? '').trim();
  if (motivo.length < 3) throw new ErroHttp(400, 'Informe o motivo.', { motivo: 'Informe o motivo (mínimo 3 caracteres).' });
  if (motivo.length > 500) throw new ErroHttp(400, 'Motivo muito longo.', { motivo: 'Máximo de 500 caracteres.' });
  return motivo;
}

export {
  paraSnake, linhaParaObjeto, emTransacao, registrarAuditoria, lerId, lerMotivo, mascararEmail, mensagemDoErro, ErroHttp,
};
