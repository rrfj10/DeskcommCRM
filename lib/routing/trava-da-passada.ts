import pg from "pg";
import { logger } from "@/lib/logger";

const CHAVE = "routing-worker:passada:v1";
export interface TravaDaPassada {
  estado: "adquirida" | "ocupada" | "indisponivel" | "sem_conexao";
  viva(): boolean;
  liberar(): Promise<void>;
}

/** Sessão exclusiva de Postgres direto, fora de transação, nunca pelo PostgREST. */
export async function pegarTravaDoRoteamento(
  url = process.env.SUPABASE_DB_URL,
): Promise<TravaDaPassada> {
  const semTrava = (estado: TravaDaPassada["estado"]): TravaDaPassada => ({
    estado,
    // Sem trava não há sessão a perder: a rodada segue pelo claim por evento.
    viva: () => estado !== "ocupada",
    liberar: async () => {},
  });
  // Instalações sem conexão direta conservam o CAS por evento.
  if (!url) return semTrava("sem_conexao");
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 1500,
    query_timeout: 1500,
    keepAlive: true,
  });
  let viva = true;
  let liberada = false;
  client.on("error", () => {
    viva = false;
  });
  client.on("end", () => {
    viva = false;
  });
  try {
    await client.connect();
    const { rows } = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock(hashtextextended($1, 0)) as locked",
      [CHAVE],
    );
    if (rows[0]?.locked !== true) {
      await client.end();
      return semTrava("ocupada");
    }
    return {
      estado: "adquirida",
      viva: () => viva,
      liberar: async () => {
        if (liberada) return;
        liberada = true;
        viva = false;
        await client
          .end()
          .catch(() => logger.warn("[routing-worker] encerramento da sessão da trava falhou"));
      },
    };
  } catch {
    await client.end().catch(() => undefined);
    logger.warn("[routing-worker] trava de passada indisponível");
    return semTrava("indisponivel");
  }
}
