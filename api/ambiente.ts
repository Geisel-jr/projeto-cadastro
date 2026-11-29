// Carrega o .env para process.env. Precisa ser o PRIMEIRO import de quem liga um programa
// (server.ts, worker.ts...): com import, os módulos importados rodam antes do código de quem
// importa, e vários deles (db.ts, tokens.ts...) leem process.env assim que carregam.
import dotenv from 'dotenv';

dotenv.config({ quiet: true });
