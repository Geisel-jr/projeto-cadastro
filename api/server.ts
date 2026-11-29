// Liga a API: carrega o .env, atualiza o banco e começa a aceitar requisições.
import './ambiente.ts'; // carrega o .env (precisa ser o primeiro import)

import { app, pool } from './app.ts';
import { migrar } from './db.ts';
import { prepararStorage } from './storage.ts';
import { criarAdministradorInicial, limparSessoesAntigas } from './auth.ts';
import { limparPedidosAntigos } from './recuperacao.ts';
import { limparDesafiosAntigos } from './mfa.ts';
import { popularDadosExemplo } from './seeds.ts';
import { prepararSegredo } from './tokens.ts';
import { agendarAvisoSemanal } from './avisos.ts';
import { mensagemDoErro } from './util.ts';

// ========== INICIAR SERVIDOR ==========

const PORT = process.env.PORT || 5000;

migrar()
  .then(async () => {
    await prepararSegredo(pool);
    const primeiraSubida = await criarAdministradorInicial(pool); // true só com o banco ainda sem usuários
    await prepararStorage();
    // Dados de exemplo só na primeira subida: um banco que já tem dados nunca recebe o seed
    if (primeiraSubida && process.env.DADOS_EXEMPLO !== 'false') {
      await popularDadosExemplo(pool).catch((erro) => console.error('❌ Dados de exemplo não gravados:', mensagemDoErro(erro)));
    }
  })
  .then(() => {
    const limpar = () => {
      limparSessoesAntigas(pool);
      limparPedidosAntigos(pool);
      limparDesafiosAntigos(pool);
    };
    limpar();
    setInterval(limpar, 6 * 60 * 60 * 1000).unref();
    agendarAvisoSemanal(pool); // e-mail semanal de documentos vencendo
    app.listen(PORT, () => {
      console.log(`✅ Servidor rodando em http://localhost:${PORT}`);
    });
  })
  .catch((erro) => {
    console.error('❌ Erro ao preparar o banco de dados:', mensagemDoErro(erro));
    process.exit(1);
  });
