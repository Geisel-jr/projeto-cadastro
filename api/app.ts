// Monta a API (rotas, segurança e tratamento de erros) sem ligar o servidor.
// O server.ts liga o servidor; os testes de integração usam este arquivo direto.
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

import { pool } from './db.ts';
import rotasCadastro from './cadastros.ts';
import { rotasDocumentos, buscarVencimentos, TIPOS_DOCUMENTO, TIPOS_ARQUIVO, TAMANHO_MAXIMO } from './documentos.ts';
import { enviarAviso } from './avisos.ts';
import { publicarEmailEmpresa } from './fila.ts';
import { REGRAS_EMPRESA, REGRAS_PESSOA } from './validacoes.ts';
import { COLUNAS_EMPRESA, COLUNAS_PESSOA, mascararCpf, mascararRg } from './exportacao.ts';
import { linhaParaObjeto, ErroHttp } from './util.ts';
import { rotasAuth, autenticar, exigirPapel } from './auth.ts';
import { rotasUsuarios } from './usuarios.ts';
import { rotasRecuperacao } from './recuperacao.ts';
import swaggerUi from 'swagger-ui-express';
import especificacao from './openapi.ts';
import type { ErrorRequestHandler } from 'express';
import type { ErrosCampos } from './util.ts';

const app = express();

// Cabeçalhos de segurança (X-Content-Type-Options, X-Frame-Options, CSP etc.)
app.use(helmet());

// CORS só para as origens do front (lista em CORS_ORIGINS), com envio de cookies
const ORIGENS = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:3001').split(',').map((o) => o.trim());
app.use(cors({
  origin: ORIGENS,
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
}));

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// IP de origem (o nginx repassa o IP real no cabeçalho X-Real-IP)
app.use('/api', (req, _res, next) => {
  req.ipOrigem = (req.get('x-real-ip') || req.ip || '').replace(/^::ffff:/, '');
  next();
});

// Limite geral contra abuso: 600 requisições a cada 5 minutos por IP
app.use('/api', rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ipOrigem),
  handler: (_req, res) => res.status(429).json({ error: 'Muitas requisições. Aguarde um pouco.' }),
}));

// Verifica se a API e o banco estão no ar
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'erro', error: 'Banco de dados indisponível.' });
  }
});

// Documentação interativa da API (Swagger), pública. A descrição está em openapi.ts.
app.get('/api/docs/openapi.json', (_req, res) => res.json(especificacao));
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(especificacao, { customSiteTitle: 'CadastroHub · API' }));

// ========== AUTENTICAÇÃO (rotas públicas) ==========

app.use('/api/auth', rotasAuth({ pool }));
app.use('/api/auth', rotasRecuperacao({ pool })); // "esqueci minha senha" (público)

// Daqui para baixo, toda rota exige login
app.use('/api', autenticar);

app.use('/api/usuarios', exigirPapel('admin'), rotasUsuarios({ pool }));

// ========== DOCUMENTOS (anexos das empresas) ==========

// Tipos de documento e formatos aceitos, usados pelo front
app.get('/api/documentos/tipos', (_req, res) => {
  res.json({
    tipos: TIPOS_DOCUMENTO,
    extensoes: Object.values(TIPOS_ARQUIVO).flat(),
    tamanhoMaximo: TAMANHO_MAXIMO,
  });
});

// Documentos vencidos ou que vencem nos próximos N dias (padrão 30), para o painel
app.get('/api/documentos/vencimentos', async (req, res) => {
  res.json(await buscarVencimentos(pool, Math.min(Math.max(Number(req.query.dias) || 30, 1), 365)));
});

// Manda agora, por e-mail, o aviso de vencimentos que normalmente sai toda semana (ver avisos.ts)
app.post('/api/documentos/vencimentos/aviso', exigirPapel('admin'), async (_req, res) => {
  res.json(await enviarAviso(pool));
});

app.use('/api/empresas/:empresaId/documentos', rotasDocumentos({ pool }));

// ========== FILA (RabbitMQ) ==========

// Coloca na fila o pedido de mandar por e-mail os dados da empresa deste CNPJ.
// Quem lê a fila e manda o e-mail é o worker (worker.ts), em outro container.
app.post('/api/empresas/enviar-dados', async (req, res) => {
  const cnpj = String(req.body?.cnpj ?? '').trim().slice(0, 30);
  if (!cnpj) throw new ErroHttp(400, 'Informe o CNPJ.', { cnpj: 'Informe o CNPJ.' });
  await publicarEmailEmpresa(cnpj, req.usuario);
  res.status(202).json({ mensagem: 'Pedido colocado na fila. O e-mail sai em instantes.' });
});

// ========== CADASTROS ==========

app.use('/api/empresas', rotasCadastro({
  pool,
  tabela: 'empresas',
  regras: REGRAS_EMPRESA,
  busca: {
    texto: ['t.nome', 't.nome_fantasia', 't.email', 't.cidade'],
    digitos: ['t.cnpj', 't.telefone', 't.celular', 't.cep'],
  },
  ordenacao: {
    nome: 'COALESCE(t.nome_fantasia, t.nome)',
    cnpj: 't.cnpj',
    cidade: 't.cidade',
    documentos: 'total_documentos',
    criado: 't.criado_em',
    excluido: 't.excluido_em',
  },
  opcoes: ['t.nome_fantasia', 't.nome'],
  exportacao: COLUNAS_EMPRESA,
  // Empresa nova: a confirmação com os dados vai para o e-mail dela, pela fila
  aoCriar: (empresa, req) => publicarEmailEmpresa(String(empresa.cnpj), req.usuario),
  // Junto com a empresa vem a quantidade de documentos e se falta o Cartão CNPJ
  consulta: `SELECT t.*,
               (SELECT COUNT(*) FROM documentos d
                 WHERE d.empresa_id = t.id AND d.excluido_em IS NULL)::int AS total_documentos,
               NOT EXISTS (SELECT 1 FROM documentos d
                 WHERE d.empresa_id = t.id AND d.excluido_em IS NULL AND d.tipo = 'Cartão CNPJ') AS falta_cartao_cnpj,
               -- documentos vencidos sem uma versão mais nova e válida do mesmo tipo
               (SELECT COUNT(*) FROM documentos d
                 WHERE d.empresa_id = t.id AND d.excluido_em IS NULL AND d.validade < CURRENT_DATE
                   AND NOT EXISTS (SELECT 1 FROM documentos n
                     WHERE n.empresa_id = d.empresa_id AND n.excluido_em IS NULL AND n.tipo = d.tipo
                       AND COALESCE(n.descricao, '') = COALESCE(d.descricao, '')
                       AND n.validade > d.validade))::int AS documentos_vencidos
             FROM empresas t`,
}));

app.use('/api/pessoas', rotasCadastro({
  pool,
  tabela: 'pessoas',
  regras: REGRAS_PESSOA,
  busca: {
    texto: ['t.nome', 't.nome_social', 't.email', 't.profissao', 't.cargo', 'e.nome', 'e.nome_fantasia'],
    digitos: ['t.cpf', 't.telefone', 't.celular'],
  },
  ordenacao: {
    nome: 'COALESCE(t.nome_social, t.nome)',
    cpf: 't.cpf',
    nascimento: 't.data_nascimento',
    profissao: 't.profissao',
    criado: 't.criado_em',
    excluido: 't.excluido_em',
  },
  exportacao: COLUNAS_PESSOA,
  // LGPD: CPF e RG mascarados na lista; quem abre os dados completos fica na auditoria
  privacidade: { mascarar: (p) => ({ ...p, cpf: mascararCpf(p.cpf as string | null), rg: mascararRg(p.rg as string | null) }) },
  consulta: `SELECT t.*, COALESCE(e.nome_fantasia, e.nome) AS empresa_nome
             FROM pessoas t LEFT JOIN empresas e ON e.id = t.empresa_id`,
  // A empresa vinculada precisa existir e estar ativa
  verificar: async (db, dados, erros): Promise<ErrosCampos> => {
    if (!dados.empresaId || erros.empresaId) return {};
    const { rowCount } = await db.query(
      'SELECT 1 FROM empresas WHERE id = $1 AND excluido_em IS NULL', [dados.empresaId]
    );
    return rowCount ? {} : { empresaId: 'Empresa não encontrada ou excluída.' };
  },
}));

// ========== AUDITORIA ==========

// Lista as ações registradas, com filtros opcionais e paginação
app.get('/api/auditoria', async (req, res) => {
  const filtros: string[] = [];
  const parametros: (string | number)[] = [];
  // "?" na condição vira o próximo $1, $2... (o valor vai separado, nunca no texto do SQL)
  const filtrar = (condicao: string, valor: string) => {
    parametros.push(valor);
    filtros.push(condicao.replace('?', `$${parametros.length}`));
  };

  if (req.query.entidade) filtrar('entidade = ?', String(req.query.entidade));
  // Aberturas de dados pessoais (VISUALIZAR) só aparecem quando filtradas: são muitas e
  // tomariam a linha do tempo. No histórico de cada pessoa elas aparecem sempre.
  if (req.query.acao) filtrar('acao = ?', String(req.query.acao));
  else filtros.push("acao <> 'VISUALIZAR'");
  if (req.query.usuario) filtrar('usuario ILIKE ?', `%${req.query.usuario}%`);

  const limite = Math.min(Number(req.query.limite) || 30, 100);
  const pagina = Math.max(Number(req.query.pagina) || 1, 1);
  parametros.push(limite + 1, (pagina - 1) * limite);

  const { rows } = await pool.query(
    `SELECT * FROM auditoria
     ${filtros.length ? `WHERE ${filtros.join(' AND ')}` : ''}
     ORDER BY data DESC, id DESC
     LIMIT $${parametros.length - 1} OFFSET $${parametros.length}`,
    parametros
  );

  res.json({ itens: rows.slice(0, limite).map((linha) => linhaParaObjeto(linha)), temMais: rows.length > limite });
});

// Números exibidos no painel
app.get('/api/resumo', async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM empresas WHERE excluido_em IS NULL)::int     AS empresas,
      (SELECT COUNT(*) FROM empresas WHERE excluido_em IS NOT NULL)::int AS empresas_excluidas,
      (SELECT COUNT(*) FROM pessoas  WHERE excluido_em IS NULL)::int     AS pessoas,
      (SELECT COUNT(*) FROM pessoas  WHERE excluido_em IS NOT NULL)::int AS pessoas_excluidas,
      (SELECT COUNT(*) FROM auditoria WHERE data >= NOW() - INTERVAL '24 hours')::int AS acoes_dia
  `);
  res.json(linhaParaObjeto(rows[0]));
});

// ========== TRATAMENTO DE ERROS ==========

// CPF/CNPJ duplicado: qual campo destacar e qual mensagem mostrar
const DUPLICADOS: Record<string, { campo: string; mensagem: string }> = {
  empresas_cnpj_ativo: { campo: 'cnpj', mensagem: 'Já existe uma empresa ativa com este CNPJ.' },
  pessoas_cpf_ativo: { campo: 'cpf', mensagem: 'Já existe uma pessoa ativa com este CPF.' },
  usuarios_email: { campo: 'email', mensagem: 'Já existe um usuário com este e-mail.' },
};

// Erros que chegam aqui: os nossos (ErroHttp), os do multer (upload), do JSON mal formado (body-parser)
// e do PostgreSQL (code e constraint)
interface ErroCapturado extends Error {
  code?: string;
  type?: string;
  constraint?: string;
}

// O Express só reconhece o tratador de erros pelos 4 parâmetros, mesmo sem usar o último
const tratarErros: ErrorRequestHandler = (erro: ErroCapturado, _req, res, _next) => {
  if (erro instanceof ErroHttp) {
    return res.status(erro.status).json({ error: erro.message, erros: erro.erros });
  }
  if (erro.name === 'MulterError') {
    const mensagem = erro.code === 'LIMIT_FILE_SIZE'
      ? `Arquivo maior que ${TAMANHO_MAXIMO / 1024 / 1024} MB.`
      : 'Envio de arquivo inválido.';
    return res.status(400).json({ error: mensagem, erros: { arquivo: mensagem } });
  }
  if (erro.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido.' });
  }
  if (erro.code === '23505') {
    const duplicado = erro.constraint ? DUPLICADOS[erro.constraint] : undefined;
    return res.status(409).json({
      error: duplicado?.mensagem || 'Registro duplicado.',
      erros: duplicado && { [duplicado.campo]: duplicado.mensagem },
    });
  }
  console.error(erro);
  res.status(500).json({ error: 'Erro interno no servidor.' });
};
app.use(tratarErros);

export { app, pool };
