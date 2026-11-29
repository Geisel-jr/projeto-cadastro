import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import type { Papel, UsuarioBanco } from './tipos.ts';

// Segredo usado para assinar os JWT. Em produção deve vir do ambiente (JWT_SECRET).
// Sem ele, prepararSegredo() gera um na primeira subida e guarda no banco.
let SEGREDO: string | null = process.env.JWT_SECRET || null;

// Roda antes do servidor aceitar requisições. Com o segredo no banco, as sessões continuam
// valendo quando a API reinicia (com um segredo temporário, todo mundo seria deslogado).
// O backup do banco passa a conter o segredo; por isso, em produção, defina JWT_SECRET.
async function prepararSegredo(pool: Pool): Promise<void> {
  if (SEGREDO) return;
  const { rows } = await pool.query<{ valor: string }>(
    `INSERT INTO configuracoes (chave, valor) VALUES ('jwt_secret', $1)
     ON CONFLICT (chave) DO UPDATE SET chave = EXCLUDED.chave
     RETURNING valor`,
    [crypto.randomBytes(48).toString('base64url')]
  );
  SEGREDO = rows[0].valor;
  console.log('🔑 JWT_SECRET não definido: usando o segredo gerado na primeira subida e guardado no banco.');
}

// O segredo sempre existe depois do prepararSegredo(); se não, é erro de quem ligou a API
function segredo(): string {
  if (!SEGREDO) throw new Error('Segredo dos tokens não preparado (chame prepararSegredo antes).');
  return SEGREDO;
}

const OPCOES = { issuer: 'cadastrohub-api', audience: 'cadastrohub-web' };
const DURACAO_ACESSO = '15m';
const DIAS_RENOVACAO = 7;

// O que vai dentro do token de acesso
export interface DadosToken {
  sub: string; // id do usuário
  nome: string;
  papel: Papel;
  sid: string; // id da sessão
  trocarSenha?: true;
}

// Token de acesso (JWT): curto, guardado só na memória do navegador.
// "sid" liga o token à sessão; "trocarSenha" bloqueia o uso até a senha ser trocada.
function gerarTokenAcesso(
  usuario: Pick<UsuarioBanco, 'id' | 'nome' | 'papel' | 'deve_trocar_senha'>,
  sessaoId: number | string | undefined
): string {
  return jwt.sign(
    {
      nome: usuario.nome,
      papel: usuario.papel,
      sid: String(sessaoId),
      ...(usuario.deve_trocar_senha && { trocarSenha: true }),
    },
    segredo(),
    { ...OPCOES, subject: String(usuario.id), expiresIn: DURACAO_ACESSO, algorithm: 'HS256' }
  );
}

// Aceita só HS256 (impede ataques com "alg: none" ou troca de algoritmo)
function verificarTokenAcesso(token: string): DadosToken {
  return jwt.verify(token, segredo(), { ...OPCOES, algorithms: ['HS256'] }) as DadosToken;
}

// Refresh token: valor aleatório opaco (não é JWT). O banco guarda só o hash dele.
function gerarTokenRenovacao() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token), expiraEm: new Date(Date.now() + DIAS_RENOVACAO * 86400000) };
}

const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

// HMAC com o segredo do servidor. Para valores curtos (ex: código de 6 dígitos), um hash
// simples seria quebrado testando todas as combinações; sem o segredo, isso não é possível.
const assinar = (valor: string): string => crypto.createHmac('sha256', segredo()).update(valor).digest('hex');

export {
  prepararSegredo, gerarTokenAcesso, verificarTokenAcesso, gerarTokenRenovacao, hashToken, assinar, DIAS_RENOVACAO,
};
