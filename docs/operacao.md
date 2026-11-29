# Operação e desenvolvimento

[Voltar ao README](../README.md)

## Documentos

Os arquivos ficam no MinIO, que funciona como o Amazon S3, no bucket `documentos`. A API cria o bucket
sozinha. No banco fica só o registro do documento: tipo, validade, nome original, tamanho e o caminho do
arquivo no MinIO.

- Tipos: Cartão CNPJ (o padrão), Contrato Social, Inscrição Estadual, Alvará de Funcionamento, Certidão
  Negativa Federal (CND), Certificado de Regularidade do FGTS (CRF), Certidão Negativa de Débitos
  Trabalhistas (CNDT), Comprovante de Endereço, Comprovante Bancário, Procuração e Outros (que exige
  uma descrição).
- Formatos aceitos: PDF, PNG, JPG, WEBP, DOCX e XLSX, com até 10 MB.
- O nome do arquivo no MinIO é gerado pela API. O nome enviado pelo usuário nunca é usado como caminho.
- Remover um documento também não apaga o arquivo. Ele continua no MinIO e pode ser restaurado.
- Anexar, remover e restaurar aparecem no histórico da empresa.
- A lista de empresas avisa quando falta o cartão CNPJ.

O painel do MinIO fica em http://localhost:9001 (usuário `minioadmin`, senha `minioadmin123`).

A imagem oficial `minio/minio` não é mais publicada no Docker Hub. Por isso o projeto usa a
`pgsty/minio`, uma versão mantida pela comunidade que funciona do mesmo jeito.

## Backup

O container `backup` faz uma cópia quando sobe e depois a cada 24 horas, na pasta `backups/` do projeto
(que não vai para o git).

- `backups/banco/AAAA-MM-DD_HH-MM-SS.dump` é a cópia completa do banco feita com `pg_dump`, inclusive a
  auditoria. Ficam guardadas as dos últimos 7 dias.
- `backups/arquivos/` é uma cópia dos documentos do MinIO. Como nenhum documento é apagado de verdade,
  essa pasta só cresce, e cada backup copia apenas o que é novo.

O intervalo, quantos dias guardar e o fuso horário podem ser mudados no `.env`
(`BACKUP_INTERVALO_HORAS`, `BACKUP_RETENCAO_DIAS` e `FUSO_HORARIO`).

```bash
docker compose exec backup backup.sh agora      # faz um backup na hora
docker compose exec backup restaurar.sh         # lista os backups disponíveis
docker compose exec -e CONFIRMAR=sim backup restaurar.sh ultimo   # restaura o mais recente
docker compose restart api                      # depois de restaurar
```

Cuidado: restaurar troca todos os dados atuais pelos do backup, inclusive a auditoria feita depois dele.
Por isso o comando só roda com `CONFIRMAR=sim`. Para não perder tudo se o computador der problema,
copie a pasta `backups/` para outro lugar, como um HD externo ou a nuvem.

## Como rodar sem Docker

Precisa do Node.js 24 (a versão está no arquivo `.nvmrc`) e de um PostgreSQL.

1. Crie o banco `cadastros_db` no seu PostgreSQL. As tabelas são criadas pela API quando ela inicia.
   Para os anexos funcionarem, suba só o MinIO com `docker compose up -d minio`.
2. Rode a API:
   ```bash
   cd api
   cp .env.example .env   # coloque a senha do seu PostgreSQL
   npm install
   npm run dev
   ```
3. Rode o front-end em outro terminal, na pasta raiz do projeto:
   ```bash
   npm install
   npm start
   ```
   O Vite abre o front em http://localhost:3000, que usa a API em `http://localhost:5000/api`. Para
   apontar para outro endereço, use a variável `VITE_API_URL`.

## Testes

```bash
npm test                       # front-end (Vitest)
npm run lint                   # front-end: confere o código com o ESLint
cd api && npm test             # API: validações, senhas, tokens, funções auxiliares e documentação
cd api && npm run test:integracao   # API de verdade conversando com um banco de teste
cd api && npm run test:cobertura    # os dois juntos, com o relatório de cobertura
cd api && npm run lint         # API: confere o código com o ESLint
cd api && npm run tipos        # API: confere os tipos com o TypeScript
```

São 100 testes: 29 no front e 71 na API (52 de unidade e 19 de integração).

Os testes de integração sobem a API e testam as regras pelo HTTP: login e código de acesso, permissões,
cadastro com validação e CNPJ duplicado, exclusão e restauração, auditoria que não pode ser apagada,
CPF mascarado, exportação, aviso de vencimentos, gestão de usuários (senha provisória, conta desativada)
e recuperação de senha pelo link do e-mail. Eles precisam de um PostgreSQL. O jeito mais simples é
subir um só para isso:

```bash
docker run -d --rm --name pg-teste -e POSTGRES_PASSWORD=postgres -p 5434:5432 postgres:16-alpine
cd api && TESTE_DB_PORT=5434 npm run test:integracao
docker stop pg-teste
```

Eles criam e apagam um banco chamado `cadastros_teste` e nunca mexem no `cadastros_db`.

A cobertura mostra quanto do código da API os testes exercitam. Hoje está em 84% das linhas. O comando
`test:cobertura` falha se ela cair abaixo de 80%, assim ninguém tira testes sem perceber.

No GitHub Actions, a cada push, o CI passa o ESLint, confere os tipos, roda esses testes com a cobertura, sobe o sistema
inteiro no Docker e testa login, cadastros, documentos, backup, recuperação de senha e o código de acesso.

## Pastas do projeto

```
├── src/                  # Front-end React
│   ├── cadastros/        # Campos, abas e colunas dos formulários
│   ├── paginas/          # Login, painel, listas, formulário, auditoria e usuários
│   ├── components/       # Componentes reaproveitados (modal, histórico, campos, ícones)
│   ├── utils/            # Máscaras, validações, formatação e busca de CEP/CNPJ
│   ├── sessao.js         # Token de acesso em memória e renovação automática
│   ├── rotas.js          # Endereços das páginas e título da aba
│   └── api.js            # Chamadas à API
├── api/                  # API Node.js/Express em TypeScript (o Node 24 roda os .ts direto)
│   ├── server.ts         # Liga a API: migrations, primeiro usuário, seed e tarefas agendadas
│   ├── app.ts            # Rotas, segurança, auditoria e tratamento de erros
│   ├── auth.ts           # Login (senha e Google), sessões e proteção das rotas
│   ├── usuarios.ts       # Gestão de usuários (administrador)
│   ├── recuperacao.ts    # Esqueci minha senha (link por e-mail)
│   ├── mfa.ts            # Código de acesso por e-mail
│   ├── email.ts          # Envio de e-mails (SMTP / Mailpit)
│   ├── senhas.ts         # Hash e regras de senha (scrypt)
│   ├── tokens.ts         # JWT de acesso e refresh tokens
│   ├── test/             # Testes de unidade (node --test)
│   ├── integracao/       # Testes de integração (API + banco de teste)
│   ├── cadastros.ts      # Rotas de cadastro (com soft delete e auditoria)
│   ├── documentos.ts     # Rotas de documentos (envio, download, remoção e restauração)
│   ├── storage.ts        # Conexão com o MinIO
│   ├── validacoes.ts     # Validação dos dados recebidos
│   ├── db.ts             # Conexão com o banco e migrations
│   ├── util.ts           # Funções comuns (transação, auditoria, erros HTTP)
│   ├── tipos.ts          # Tipos das linhas do banco usadas em vários arquivos
│   ├── express.d.ts      # Campos que a API acrescenta na requisição (usuário logado, IP)
│   ├── ambiente.ts       # Carrega o .env (primeiro import de quem liga um programa)
│   ├── tsconfig.json     # Regras do TypeScript (npm run tipos confere os tipos)
│   ├── openapi.ts        # Descrição da API mostrada pelo Swagger em /api/docs
│   ├── exportacao.ts     # Planilhas CSV e máscara do CPF na lista
│   ├── avisos.ts         # E-mail semanal de documentos vencendo
│   ├── fila.ts           # Conexão com o RabbitMQ e publicação na fila
│   ├── worker.ts         # Worker: lê a fila e manda os e-mails com os dados das empresas
│   ├── filas-demonstracao.ts  # Mostra a diferença entre ack automático e manual
│   ├── seeds.ts          # Cadastra os dados de exemplo na primeira vez
│   ├── seeds/            # Dados de exemplo (empresas, pessoas e documentos fictícios)
│   └── migrations/       # Scripts SQL que criam e atualizam o banco
├── docs/                 # Esta documentação
├── backup/               # Imagem e scripts de backup e restauração (pg_dump + mc)
├── index.html            # Página base do front (o Vite injeta o código)
├── vite.config.js        # Configuração do Vite e dos testes do front
├── nginx.conf            # Servidor do front (repassa /api para a API)
├── dockerfile            # Imagem do front
└── docker-compose.yml    # Sobe banco, MinIO, RabbitMQ, API, worker, front, e-mail e backup juntos
```
