import crypto from 'node:crypto';

// Parâmetros recomendados pela OWASP para scrypt (N=2^17, r=8, p=1).
// Ficam gravados junto do hash, então dá para aumentá-los no futuro sem quebrar senhas antigas.
interface ParametrosScrypt {
  N: number;
  r: number;
  p: number;
}
const PADRAO: ParametrosScrypt = { N: 2 ** 17, r: 8, p: 1 };
const TAMANHO_CHAVE = 32;
const MEMORIA_MAXIMA = 256 * 1024 * 1024; // scrypt com N=2^17 usa ~128 MB

// crypto.scrypt em forma de Promise (o promisify não acha a versão com opções)
const derivar = (senha: string, sal: Buffer, { N, r, p }: ParametrosScrypt, tamanho: number) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(senha.normalize('NFKC'), sal, tamanho, { N, r, p, maxmem: MEMORIA_MAXIMA }, (erro, chave) =>
      (erro ? reject(erro) : resolve(chave)));
  });

// Formato: scrypt$N$r$p$sal(base64)$chave(base64)
async function gerarHash(senha: string): Promise<string> {
  const sal = crypto.randomBytes(16);
  const chave = await derivar(senha, sal, PADRAO, TAMANHO_CHAVE);
  return ['scrypt', PADRAO.N, PADRAO.r, PADRAO.p, sal.toString('base64'), chave.toString('base64')].join('$');
}

async function conferirSenha(senha: string, hash: string | null | undefined): Promise<boolean> {
  const partes = String(hash || '').split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, N, r, p, sal, chave] = partes;
  const esperado = Buffer.from(chave, 'base64');
  const obtido = await derivar(senha, Buffer.from(sal, 'base64'), { N: Number(N), r: Number(r), p: Number(p) }, esperado.length);
  return crypto.timingSafeEqual(obtido, esperado); // comparação em tempo constante
}

// Quando o e-mail não existe, faz o mesmo trabalho de uma conferência real.
// Assim o tempo de resposta não revela quais e-mails estão cadastrados.
let hashFicticio: string | undefined;
async function conferirSenhaFicticia(senha: string): Promise<false> {
  hashFicticio ??= await gerarHash(crypto.randomBytes(16).toString('hex'));
  await conferirSenha(senha, hashFicticio);
  return false;
}

// Regra mínima de senha: 8 a 128 caracteres, com letras e números.
// Devolve a mensagem do problema, ou null quando a senha serve.
function validarForcaSenha(senha: unknown): string | null {
  if (typeof senha !== 'string' || senha.length < 8) return 'Use pelo menos 8 caracteres.';
  if (senha.length > 128) return 'Use no máximo 128 caracteres.';
  if (!/\p{L}/u.test(senha) || !/\d/.test(senha)) return 'Use letras e números.';
  return null;
}

export { gerarHash, conferirSenha, conferirSenhaFicticia, validarForcaSenha };
