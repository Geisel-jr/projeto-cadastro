// Campos que a API acrescenta na requisição do Express:
//   ipOrigem  -> app.ts (IP real, repassado pelo nginx)
//   o resto   -> autenticar(), em auth.ts, a partir do token de acesso
declare global {
  namespace Express {
    interface Request {
      ipOrigem: string;
      usuarioId?: number;
      usuario?: string;
      papel?: string;
      sessaoId?: number;
      trocarSenha?: boolean;
    }
  }
}

export {};
