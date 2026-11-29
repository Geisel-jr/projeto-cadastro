import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { enviarArquivo, lerArquivo, removerArquivo } from './storage.ts';
import { linhaParaObjeto, emTransacao, registrarAuditoria, lerId, lerMotivo, ErroHttp } from './util.ts';
import type { Request } from 'express';
import type { Pool } from 'pg';
import type { Banco, DadosAuditoria, ErrosCampos, Registro } from './util.ts';
import type { Vencimento } from './tipos.ts';

// Documento como a API devolve (camelCase), com o nome da empresa
interface Documento {
  id: number;
  empresaId: number;
  tipo: string;
  descricao: string | null;
  validade: string | null;
  nomeArquivo: string;
  objeto: string;
  contentType: string;
  tamanho: number;
  excluidoEm: Date | null;
  empresaNome: string;
}

// As rotas ficam em /api/empresas/:empresaId/documentos: o empresaId vem da parte "de cima"
// da URL (mergeParams), que o tipo padrão da rota não conhece
const empresaDaUrl = (req: Request) => lerId(req.params.empresaId);

// Tipos de documento oferecidos no cadastro. "Cartão CNPJ" é o padrão.
const TIPOS_DOCUMENTO = [
  'Cartão CNPJ',
  'Contrato Social',
  'Inscrição Estadual',
  'Alvará de Funcionamento',
  'Certidão Negativa Federal (CND)',
  'Certificado de Regularidade do FGTS (CRF)',
  'Certidão Negativa de Débitos Trabalhistas (CNDT)',
  'Comprovante de Endereço',
  'Comprovante Bancário',
  'Procuração',
  'Outros',
];

const TIPOS_ARQUIVO: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
};
const TAMANHO_MAXIMO = 10 * 1024 * 1024; // 10 MB

// O arquivo fica na memória só até ser enviado ao MinIO
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: TAMANHO_MAXIMO, files: 1 } });

const CONSULTA = `SELECT d.*, COALESCE(e.nome_fantasia, e.nome) AS empresa_nome
                  FROM documentos d JOIN empresas e ON e.id = d.empresa_id`;

// Navegadores enviam o nome do arquivo em UTF-8, mas o multer o lê como latin1
function nomeOriginal(arquivo: Express.Multer.File): string {
  const nome = arquivo.originalname;
  if ([...nome].some((c) => c.charCodeAt(0) > 255)) return nome;
  const convertido = Buffer.from(nome, 'latin1').toString('utf8');
  return convertido.includes('�') ? nome : convertido;
}

// Rotas de documentos de uma empresa: /api/empresas/:empresaId/documentos
function rotasDocumentos({ pool }: { pool: Pool }) {
  const router = express.Router({ mergeParams: true });

  const buscarEmpresa = async (db: Banco, empresaId: number) => {
    const { rows } = await db.query<{ id: number; excluido_em: Date | null }>('SELECT id, excluido_em FROM empresas WHERE id = $1', [empresaId]);
    if (!rows[0]) throw new ErroHttp(404, 'Empresa não encontrada.');
    return rows[0];
  };

  const buscarDocumento = async (db: Banco, empresaId: number, docId: number, bloquear = false): Promise<Documento> => {
    const { rows } = await db.query(
      `${CONSULTA} WHERE d.id = $1 AND d.empresa_id = $2${bloquear ? ' FOR UPDATE OF d' : ''}`,
      [docId, empresaId]
    );
    if (!rows[0]) throw new ErroHttp(404, 'Documento não encontrado.');
    return linhaParaObjeto<Documento>(rows[0]);
  };

  // As ações com anexos aparecem no histórico da própria empresa
  const auditar = (db: Banco, req: Request, empresaId: number, acao: string, dados: Pick<DadosAuditoria, 'antes' | 'depois' | 'motivo'>) =>
    registrarAuditoria(db, req, { entidade: 'empresas', registroId: empresaId, acao, ...dados });

  router.get('/', async (req, res) => {
    const empresaId = empresaDaUrl(req);
    const excluidos = req.query.status === 'excluidos';
    const { rows } = await pool.query(
      `${CONSULTA} WHERE d.empresa_id = $1 AND d.excluido_em IS ${excluidos ? 'NOT ' : ''}NULL
       ORDER BY d.criado_em DESC`,
      [empresaId]
    );
    res.json(rows.map((linha) => linhaParaObjeto(linha)));
  });

  router.post('/', upload.single('arquivo'), async (req, res) => {
    const empresaId = empresaDaUrl(req);
    const arquivo = req.file;
    const corpo: Registro = req.body ?? {};
    const tipo = String(corpo.tipo || '').trim();
    const descricao = String(corpo.descricao || '').trim() || null;
    const validade = String(corpo.validade || '').trim() || null;

    const erros: ErrosCampos = {};
    if (!arquivo) erros.arquivo = 'Selecione um arquivo.';
    if (!TIPOS_DOCUMENTO.includes(tipo)) erros.tipo = 'Tipo de documento inválido.';
    if (tipo === 'Outros' && !descricao) erros.descricao = 'Descreva o documento.';
    if (descricao && descricao.length > 150) erros.descricao = 'Máximo de 150 caracteres.';
    if (validade && (!/^\d{4}-\d{2}-\d{2}$/.test(validade) || isNaN(Date.parse(validade)))) {
      erros.validade = 'Data inválida.';
    }

    const nome = arquivo ? nomeOriginal(arquivo) : '';
    const extensao = path.extname(nome).toLowerCase();
    if (arquivo && !TIPOS_ARQUIVO[arquivo.mimetype]?.includes(extensao)) {
      erros.arquivo = 'Formato não permitido. Envie PDF, imagem (PNG, JPG, WEBP), DOCX ou XLSX.';
    }
    // Sem arquivo, "erros" já tem a mensagem; o !arquivo aqui é para o TypeScript saber que daqui para baixo ele existe
    if (Object.keys(erros).length > 0 || !arquivo) throw new ErroHttp(400, 'Verifique os campos destacados.', erros);

    const empresa = await buscarEmpresa(pool, empresaId);
    if (empresa.excluido_em) throw new ErroHttp(409, 'Não é possível anexar documentos a uma empresa excluída.');

    // O nome no storage é gerado (nunca o nome enviado pelo usuário)
    const objeto = `empresas/${empresaId}/${crypto.randomUUID()}${extensao}`;
    await enviarArquivo(objeto, arquivo.buffer, arquivo.mimetype);

    try {
      const documento = await emTransacao(pool, async (db) => {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO documentos (empresa_id, tipo, descricao, validade, nome_arquivo, objeto, content_type, tamanho, criado_por)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [empresaId, tipo, descricao, validade, nome.slice(0, 255), objeto, arquivo.mimetype, arquivo.size, req.usuario]
        );
        const novo = await buscarDocumento(db, empresaId, rows[0].id);
        await auditar(db, req, empresaId, 'ANEXAR', { depois: novo });
        return novo;
      });
      res.status(201).json(documento);
    } catch (erro) {
      await removerArquivo(objeto); // não deixa arquivo órfão no storage
      throw erro;
    }
  });

  // Visualiza (inline) ou baixa (?download=1) o arquivo
  router.get('/:docId/arquivo', async (req, res) => {
    const documento = await buscarDocumento(pool, empresaDaUrl(req), lerId(req.params.docId));
    const fluxo = await lerArquivo(documento.objeto);

    const disposicao = req.query.download ? 'attachment' : 'inline';
    res.set({
      'Content-Type': documento.contentType,
      'Content-Length': String(documento.tamanho),
      'Content-Disposition': `${disposicao}; filename*=UTF-8''${encodeURIComponent(documento.nomeArquivo)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    fluxo.on('error', () => res.destroy());
    fluxo.pipe(res);
  });

  // Soft delete: o arquivo continua no storage e o registro no banco
  router.delete('/:docId', async (req, res) => {
    const empresaId = empresaDaUrl(req);
    const docId = lerId(req.params.docId);
    const motivo = lerMotivo(req.body);

    const documento = await emTransacao(pool, async (db) => {
      const antes = await buscarDocumento(db, empresaId, docId, true);
      if (antes.excluidoEm) throw new ErroHttp(409, 'Este documento já foi removido.');
      await db.query(
        'UPDATE documentos SET excluido_em = NOW(), excluido_por = $1, motivo_exclusao = $2 WHERE id = $3',
        [req.usuario, motivo, docId]
      );
      const depois = await buscarDocumento(db, empresaId, docId);
      await auditar(db, req, empresaId, 'REMOVER_ANEXO', { antes, depois, motivo });
      return depois;
    });
    res.json(documento);
  });

  router.post('/:docId/restaurar', async (req, res) => {
    const empresaId = empresaDaUrl(req);
    const docId = lerId(req.params.docId);

    const documento = await emTransacao(pool, async (db) => {
      const antes = await buscarDocumento(db, empresaId, docId, true);
      if (!antes.excluidoEm) throw new ErroHttp(409, 'Este documento não está removido.');
      await db.query(
        'UPDATE documentos SET excluido_em = NULL, excluido_por = NULL, motivo_exclusao = NULL WHERE id = $1',
        [docId]
      );
      const depois = await buscarDocumento(db, empresaId, docId);
      await auditar(db, req, empresaId, 'RESTAURAR_ANEXO', { antes, depois });
      return depois;
    });
    res.json(documento);
  });

  return router;
}

// Documentos vencidos ou que vencem nos próximos N dias. Usado pelo painel e pelo aviso por e-mail.
// Considera só o documento mais recente de cada tipo por empresa: se a empresa já
// anexou uma certidão nova e válida, a antiga (vencida) não gera alerta.
async function buscarVencimentos(pool: Pool, dias = 30) {
  const { rows } = await pool.query<Registro & { dias_restantes: number }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (d.empresa_id, d.tipo, COALESCE(d.descricao, ''))
              d.id, d.empresa_id, d.tipo, d.descricao, d.validade, d.nome_arquivo,
              COALESCE(e.nome_fantasia, e.nome) AS empresa_nome,
              (d.validade - CURRENT_DATE) AS dias_restantes
         FROM documentos d
         JOIN empresas e ON e.id = d.empresa_id
        WHERE d.excluido_em IS NULL AND e.excluido_em IS NULL AND d.validade IS NOT NULL
        ORDER BY d.empresa_id, d.tipo, COALESCE(d.descricao, ''), d.validade DESC
     ) recentes
     WHERE validade <= CURRENT_DATE + $1::int
     ORDER BY validade, empresa_nome`,
    [dias]
  );
  return {
    dias,
    vencidos: rows.filter((r) => r.dias_restantes < 0).length,
    aVencer: rows.filter((r) => r.dias_restantes >= 0).length,
    itens: rows.map((linha) => linhaParaObjeto<Vencimento>(linha)),
  };
}

export { rotasDocumentos, buscarVencimentos, TIPOS_DOCUMENTO, TIPOS_ARQUIVO, TAMANHO_MAXIMO };
