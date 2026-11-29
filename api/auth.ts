import crypto from 'node:crypto';
import express from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { OAuth2Client } from 'google-auth-library';
import { gerarHash, conferirSenha, conferirSenhaFicticia, validarForcaSenha } from './senhas.ts';
import { gerarTokenAcesso, verificarTokenAcesso, gerarTokenRenovacao, hashToken, DIAS_RENOVACAO } from './tokens.ts';
import { exigeMfa, criarDesafio, conferirCodigo, reenviarCodigo, encerrarDesafios } from './mfa.ts';
import { emTransacao, registrarAuditoria, ErroHttp } from './util.ts';
import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import type { Banco } from './util.ts';
import type { Papel, UsuarioBanco } from './tipos.ts';

// Linha da tabela sessoes (migration 004). O id é BIGINT: o pg devolve como texto.
interface Sessao {
  id: string;
  usuario_id: number;
  expira_em: Date;
  revogado_em: Date | null;
  substituida_por: string | null;
}

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || null;
const google = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;

// Cookie do refresh token: inacessível ao JavaScript (httpOnly), enviado só para
// /api/auth e nunca em requisições vindas de outros sites (SameSite=Strict).
const COOKIE = 'cadastrohub_renovacao';
const OPCOES_COOKIE: CookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.COOKIE_SECURE === 'true', // ligar em produção (HTTPS)
  path: '/api/auth',
};

// Usuário como é devolvido ao front (nunca inclui o hash da senha)
const usuarioPublico = (u: UsuarioBanco) => ({
  id: u.id,
  nome: u.nome,
  email: u.email,
  papel: u.papel,
  fotoUrl: u.foto_url,
  temSenha: Boolean(u.senha_hash),
  temGoogle: Boolean(u.google_id),
  deveTrocarSenha: u.deve_trocar_senha,
});

// Limite de tentativas de login por IP: 10 falhas a cada 15 minutos
const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ipOrigem),
  handler: (_req, res, _next, opcoes) => res.status(opcoes.statusCode).json({
    error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
  }),
});

// Requisições que usam o cookie precisam deste cabeçalho. Um site de terceiros não
// consegue enviá-lo sem passar pelo CORS, o que reforça a proteção contra CSRF.
function exigirCabecalhoApp(req: Request, res: Response, next: NextFunction) {
  if (req.get('x-requested-with') !== 'CadastroHub') {
    return res.status(403).json({ error: 'Requisição recusada.' });
  }
  next();
}

// ========== MIDDLEWARES DE PROTEÇÃO ==========

// Exige um token de acesso válido: "Authorization: Bearer <token>"
function autenticar(req: Request, res: Response, next: NextFunction) {
  const [tipo, token] = String(req.get('authorization') || '').split(' ');
  if (tipo !== 'Bearer' || !token) return res.status(401).json({ error: 'Faça login para continuar.' });

  try {
    const dados = verificarTokenAcesso(token);
    req.usuarioId = Number(dados.sub);
    req.usuario = dados.nome;
    req.papel = dados.papel;
    req.sessaoId = Number(dados.sid);
    req.trocarSenha = Boolean(dados.trocarSenha);
  } catch {
    return res.status(401).json({ error: 'Sessão expirada. Faça login novamente.', codigo: 'TOKEN_INVALIDO' });
  }

  // Com senha provisória, só as rotas de conta ficam liberadas
  if (req.trocarSenha && !req.originalUrl.startsWith('/api/auth/')) {
    return res.status(403).json({ error: 'Troque sua senha provisória para continuar.', codigo: 'TROCAR_SENHA' });
  }
  next();
}

const exigirPapel = (papel: Papel): RequestHandler => (req, res, next) =>
  req.papel === papel ? next() : res.status(403).json({ error: 'Você não tem permissão para esta ação.' });

// ========== SESSÕES ==========

async function criarSessao(db: Banco, req: Request, usuarioId: number) {
  const renovacao = gerarTokenRenovacao();
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sessoes (usuario_id, token_hash, expira_em, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [usuarioId, renovacao.hash, renovacao.expiraEm, req.ipOrigem, String(req.get('user-agent') || '').slice(0, 300)]
  );
  return { sessaoId: rows[0].id, ...renovacao };
}

const gravarCookie = (res: Response, token: string) =>
  res.cookie(COOKIE, token, { ...OPCOES_COOKIE, maxAge: DIAS_RENOVACAO * 86400000 });

// Derruba as sessões do usuário e os códigos de acesso que ainda estavam valendo
async function revogarSessoesDoUsuario(db: Banco, usuarioId: number, excetoId: number | null = null) {
  await db.query(
    'UPDATE sessoes SET revogado_em = NOW() WHERE usuario_id = $1 AND revogado_em IS NULL AND id IS DISTINCT FROM $2',
    [usuarioId, excetoId]
  );
  await encerrarDesafios(db, usuarioId);
}

// Hard delete: sessões vencidas há mais de 30 dias não têm valor de auditoria
// (os logins ficam registrados na tabela "auditoria").
const limparSessoesAntigas = (pool: Pool) =>
  pool.query("DELETE FROM sessoes WHERE expira_em < NOW() - INTERVAL '30 days'").catch(() => {});

function rotasAuth({ pool }: { pool: Pool }) {
  const router = express.Router();

  // "campo" é sempre um destes nomes fixos (nunca vem da requisição), por isso pode ir no SQL
  const buscarUsuario = async (db: Banco, campo: 'id' | 'email' | 'google_id', valor: unknown): Promise<UsuarioBanco | null> => {
    const condicao = campo === 'email' ? 'LOWER(email) = LOWER($1)' : `${campo} = $1`;
    const { rows } = await db.query<UsuarioBanco>(`SELECT * FROM usuarios WHERE ${condicao}`, [valor]);
    return rows[0] || null;
  };

  // extras: quem tentou (quando não há usuário), dados do evento e motivo da recusa
  const auditarAcesso = (
    db: Banco, req: Request, acao: string, usuario: UsuarioBanco | null,
    extras: { usuario?: string; dados?: unknown; motivo?: string } = {}
  ) =>
    registrarAuditoria(db, req, {
      entidade: 'usuarios',
      registroId: usuario?.id ?? 0,
      acao,
      usuario: usuario?.nome ?? extras.usuario,
      usuarioId: usuario?.id ?? null,
      depois: extras.dados ?? null,
      motivo: extras.motivo ?? null,
    });

  // Login concluído (senha ou Google): cria sessão, grava cookie e devolve o token de acesso
  const concluirLogin = async (req: Request, res: Response, usuario: UsuarioBanco, metodo: string) => {
    const resposta = await emTransacao(pool, async (db) => {
      const { sessaoId, token } = await criarSessao(db, req, usuario.id);
      await db.query('UPDATE usuarios SET ultimo_login_em = NOW() WHERE id = $1', [usuario.id]);
      await auditarAcesso(db, req, 'LOGIN', usuario, { dados: { metodo } });
      gravarCookie(res, token);
      return { tokenAcesso: gerarTokenAcesso(usuario, sessaoId), usuario: usuarioPublico(usuario) };
    });
    res.json(resposta);
  };

  const recusarLogin = async (req: Request, usuario: UsuarioBanco | null, emailInformado: string, motivo: string) => {
    await auditarAcesso(pool, req, 'LOGIN_FALHOU', usuario, { usuario: emailInformado.slice(0, 100), motivo });
  };

  // Configuração pública usada pela tela de login. "demo" só vem enquanto a conta de
  // demonstração existe, está ativa e ainda usa a senha pública (ver criarAdministradorInicial).
  router.get('/config', async (_req, res) => {
    const { rows } = await pool.query<{ email: string }>('SELECT email FROM usuarios WHERE demo AND ativo ORDER BY id LIMIT 1');
    res.json({
      googleClientId: GOOGLE_CLIENT_ID,
      demo: rows[0] ? { email: rows[0].email, senha: CONTA_DEMO.senha } : null,
    });
  });

  // ---------- Login com e-mail e senha ----------
  router.post('/login', limiteLogin, async (req, res) => {
    const email = String(req.body?.email ?? '').trim().slice(0, 150);
    const senha = String(req.body?.senha ?? '');
    if (!email || !senha) throw new ErroHttp(400, 'Informe e-mail e senha.');
    if (senha.length > 128) throw new ErroHttp(401, 'E-mail ou senha incorretos.');

    const usuario = await buscarUsuario(pool, 'email', email);
    const correta = usuario?.senha_hash
      ? await conferirSenha(senha, usuario.senha_hash)
      : await conferirSenhaFicticia(senha);

    // Mesma mensagem para e-mail inexistente, senha errada ou conta inativa (não revela quem existe)
    if (!correta || !usuario?.ativo) {
      await recusarLogin(req, usuario, email, !usuario ? 'E-mail não cadastrado' : !correta ? 'Senha incorreta' : 'Conta desativada');
      throw new ErroHttp(401, 'E-mail ou senha incorretos.');
    }
    // Administrador: a sessão só sai depois do código enviado por e-mail (ver mfa.ts)
    if (exigeMfa(usuario)) return res.json({ mfa: await criarDesafio(pool, req, usuario) });
    await concluirLogin(req, res, usuario, 'senha');
  });

  // ---------- Verificação em duas etapas: código enviado por e-mail ----------
  router.post('/mfa', limiteLogin, async (req, res) => {
    const resultado = await conferirCodigo(pool, String(req.body?.desafio ?? ''), String(req.body?.codigo ?? ''));
    const usuario = resultado.usuarioId ? await buscarUsuario(pool, 'id', resultado.usuarioId) : null;
    if (resultado.erro) {
      if (usuario) await recusarLogin(req, usuario, usuario.email, 'Código de acesso incorreto');
      throw new ErroHttp(resultado.status, resultado.erro);
    }
    if (!usuario?.ativo) throw new ErroHttp(410, 'Não foi possível entrar. Entre de novo.');
    await concluirLogin(req, res, usuario, 'senha e código por e-mail');
  });

  router.post('/mfa/reenviar', limiteLogin, async (req, res) => {
    res.json(await reenviarCodigo(pool, String(req.body?.desafio ?? '')));
  });

  // ---------- Login com Google ----------
  // O front recebe do Google um ID token (JWT) e o envia para cá. Aqui conferimos
  // assinatura, destinatário (nosso Client ID), validade e emissor com a biblioteca oficial.
  router.post('/google', limiteLogin, async (req, res) => {
    if (!google) throw new ErroHttp(404, 'Login com Google não está configurado.');
    const credencial = String(req.body?.credencial ?? '');
    if (!credencial || credencial.length > 4096) throw new ErroHttp(400, 'Credencial inválida.');

    let dados;
    try {
      const ticket = await google.verifyIdToken({ idToken: credencial, audience: GOOGLE_CLIENT_ID ?? undefined });
      dados = ticket.getPayload();
    } catch {
      throw new ErroHttp(401, 'Não foi possível validar o login com o Google.');
    }
    if (!dados?.sub || !dados.email || !dados.email_verified) {
      throw new ErroHttp(401, 'O e-mail da conta Google não está verificado.');
    }

    // Procura pelo id do Google; no primeiro acesso, vincula pelo e-mail verificado
    let usuario = await buscarUsuario(pool, 'google_id', dados.sub);
    if (!usuario) {
      const porEmail = await buscarUsuario(pool, 'email', dados.email);
      if (porEmail && !porEmail.google_id) {
        const { rows } = await pool.query<UsuarioBanco>(
          'UPDATE usuarios SET google_id = $1, foto_url = COALESCE(foto_url, $2) WHERE id = $3 RETURNING *',
          [dados.sub, dados.picture || null, porEmail.id]
        );
        usuario = rows[0];
      }
    }

    // Só entra quem foi cadastrado por um administrador
    if (!usuario || !usuario.ativo) {
      await recusarLogin(req, usuario, dados.email, usuario ? 'Conta desativada' : 'Conta Google sem acesso');
      throw new ErroHttp(403, `A conta ${dados.email} não tem acesso. Peça a um administrador para liberar este e-mail.`);
    }
    await concluirLogin(req, res, usuario, 'google');
  });

  // ---------- Renovação (rotação do refresh token) ----------
  router.post('/renovar', exigirCabecalhoApp, async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (!token) throw new ErroHttp(401, 'Sessão encerrada.');

    // Ou deu erro (sessão inválida), ou vem o usuário com a sessão nova
    type Renovacao = { erro: string } | { erro?: undefined; usuario: UsuarioBanco; nova: Awaited<ReturnType<typeof criarSessao>> };
    const resultado = await emTransacao(pool, async (db): Promise<Renovacao> => {
      const { rows } = await db.query<Sessao>('SELECT * FROM sessoes WHERE token_hash = $1 FOR UPDATE', [hashToken(token)]);
      const sessao = rows[0];
      if (!sessao) return { erro: 'Sessão encerrada.' };

      if (sessao.revogado_em) {
        // Um token já trocado voltou a ser usado. Se foi há poucos segundos, é só outra
        // aba renovando ao mesmo tempo; se não, é sinal de roubo: derruba todas as sessões.
        const segundos = (Date.now() - new Date(sessao.revogado_em).getTime()) / 1000;
        if (!sessao.substituida_por || segundos > 30) {
          await revogarSessoesDoUsuario(db, sessao.usuario_id);
          console.warn(`⚠️  Reuso de refresh token detectado (usuário ${sessao.usuario_id}); sessões revogadas.`);
        }
        return { erro: 'Sessão encerrada.' };
      }
      if (new Date(sessao.expira_em) < new Date()) return { erro: 'Sessão expirada.' };

      const usuario = await buscarUsuario(db, 'id', sessao.usuario_id);
      if (!usuario?.ativo) {
        await revogarSessoesDoUsuario(db, sessao.usuario_id);
        return { erro: 'Conta desativada.' };
      }

      const nova = await criarSessao(db, req, usuario.id);
      await db.query('UPDATE sessoes SET revogado_em = NOW(), substituida_por = $1 WHERE id = $2', [nova.sessaoId, sessao.id]);
      return { usuario, nova };
    });

    if (resultado.erro !== undefined) {
      res.clearCookie(COOKIE, OPCOES_COOKIE);
      throw new ErroHttp(401, resultado.erro);
    }
    gravarCookie(res, resultado.nova.token);
    res.json({
      tokenAcesso: gerarTokenAcesso(resultado.usuario, resultado.nova.sessaoId),
      usuario: usuarioPublico(resultado.usuario),
    });
  });

  // ---------- Sair ----------
  router.post('/sair', exigirCabecalhoApp, async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) {
      const { rows } = await pool.query<{ usuario_id: number }>(
        `UPDATE sessoes SET revogado_em = NOW() WHERE token_hash = $1 AND revogado_em IS NULL
         RETURNING usuario_id`,
        [hashToken(token)]
      );
      if (rows[0]) {
        const usuario = await buscarUsuario(pool, 'id', rows[0].usuario_id);
        await auditarAcesso(pool, req, 'LOGOUT', usuario);
      }
    }
    res.clearCookie(COOKIE, OPCOES_COOKIE);
    res.status(204).end();
  });

  // ---------- Conta do usuário logado ----------
  router.get('/eu', autenticar, async (req, res) => {
    const usuario = await buscarUsuario(pool, 'id', req.usuarioId);
    if (!usuario?.ativo) throw new ErroHttp(401, 'Conta desativada.');
    res.json(usuarioPublico(usuario));
  });

  router.post('/trocar-senha', autenticar, async (req, res) => {
    const senhaAtual = String(req.body?.senhaAtual ?? '');
    const novaSenha = String(req.body?.novaSenha ?? '');

    const usuario = await buscarUsuario(pool, 'id', req.usuarioId);
    if (!usuario?.ativo) throw new ErroHttp(401, 'Conta desativada.');

    // Quem já tem senha precisa confirmar a atual (quem só usa Google está criando a primeira)
    if (usuario.senha_hash && !(await conferirSenha(senhaAtual, usuario.senha_hash))) {
      throw new ErroHttp(400, 'Senha atual incorreta.', { senhaAtual: 'Senha atual incorreta.' });
    }
    const fraca = validarForcaSenha(novaSenha);
    if (fraca) throw new ErroHttp(400, fraca, { novaSenha: fraca });
    if (usuario.senha_hash && (await conferirSenha(novaSenha, usuario.senha_hash))) {
      throw new ErroHttp(400, 'A nova senha deve ser diferente da atual.', { novaSenha: 'Escolha uma senha diferente da atual.' });
    }

    const hash = await gerarHash(novaSenha);
    const atualizado = await emTransacao(pool, async (db) => {
      const { rows } = await db.query<UsuarioBanco>(
        `UPDATE usuarios SET senha_hash = $1, deve_trocar_senha = FALSE, demo = FALSE, atualizado_em = NOW()
         WHERE id = $2 RETURNING *`,
        [hash, usuario.id]
      );
      await revogarSessoesDoUsuario(db, usuario.id, req.sessaoId ?? null); // derruba as outras sessões
      await auditarAcesso(db, req, 'TROCAR_SENHA', usuario);
      return rows[0];
    });

    // Novo token de acesso, já sem a marcação de senha provisória
    res.json({ tokenAcesso: gerarTokenAcesso(atualizado, req.sessaoId), usuario: usuarioPublico(atualizado) });
  });

  return router;
}

// Conta usada quando o .env não define o primeiro administrador. Os dados aparecem na tela
// de login, para quem clonou o projeto entrar e ver o sistema já com dados de exemplo.
const CONTA_DEMO = { nome: 'Usuário Demonstração', email: 'demo@cadastrohub.local', senha: 'Demo@2026' };

// Cria o primeiro usuário quando a tabela de usuários está vazia (primeira subida).
// Devolve true nesse caso, para o servidor saber que também deve popular os dados de exemplo.
// - ADMIN_EMAIL vazio: cria a conta de demonstração (administrador, senha pública e fixa).
// - ADMIN_EMAIL preenchido: cria esse administrador com senha provisória (troca no primeiro login).
async function criarAdministradorInicial(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ total: number }>('SELECT COUNT(*)::int AS total FROM usuarios');
  if (rows[0].total > 0) return false;

  const email = process.env.ADMIN_EMAIL;
  if (!email) {
    await pool.query(
      `INSERT INTO usuarios (nome, email, senha_hash, papel, deve_trocar_senha, demo, criado_por)
       VALUES ($1, $2, $3, 'admin', FALSE, TRUE, 'sistema')`,
      [CONTA_DEMO.nome, CONTA_DEMO.email, await gerarHash(CONTA_DEMO.senha)]
    );
    console.log(`👤 Conta de demonstração criada: ${CONTA_DEMO.email} (os dados de acesso aparecem na tela de login)`);
    return true;
  }

  const senha = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  await pool.query(
    `INSERT INTO usuarios (nome, email, senha_hash, papel, deve_trocar_senha, criado_por)
     VALUES ($1, $2, $3, 'admin', TRUE, 'sistema')`,
    [process.env.ADMIN_NOME || 'Administrador', email, await gerarHash(senha)]
  );
  console.log(`👤 Administrador inicial criado: ${email}`);
  if (!process.env.ADMIN_PASSWORD) console.log(`   Senha provisória: ${senha} (troque no primeiro acesso)`);
  return true;
}

export {
  rotasAuth, autenticar, exigirPapel, criarAdministradorInicial, limparSessoesAntigas,
  revogarSessoesDoUsuario, usuarioPublico,
};
