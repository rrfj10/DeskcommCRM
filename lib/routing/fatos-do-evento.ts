import type { SupabaseClient } from "@supabase/supabase-js";

import type { CandidatoDeAgente } from "@/lib/ai/agents/agente-da-conversa";
import type { Database } from "@/lib/database.types";
import { logger } from "@/lib/logger";
import type { RegraDoNumero } from "@/lib/routing/decide";

/** O que a distribuição lê sobre UMA conversa. */
export interface FatosDoEvento {
  conversa: Pick<
    Database["public"]["Tables"]["conversations"]["Row"],
    | "id"
    | "organization_id"
    | "contact_id"
    | "channel_session_id"
    | "assigned_to_user_id"
    | "status"
    | "metadata"
    | "last_inbound_at"
    | "sector_id"
    | "bot_silenced_until"
    | "last_handoff_at"
    | "active_ai_agent_id"
  >;
  settings: { routing?: unknown } | null;
  contato: { is_personal: boolean; contact_type: string | null } | null;
  caso: { status: string; closed_at: string | null; updated_at: string | null } | null;
  regra: RegraDoNumero | null;
  /** Vazios quando nem o número nem a conversa perguntam pela IA. */
  agentes: CandidatoDeAgente[];
  versoes: string[];
}

/**
 * Os fatos numa ida só ao banco (`fn_fatos_do_roteamento`), lidos DEPOIS do
 * claim e nunca guardados entre eventos.
 *
 * Devolve `null` quando a função falta (app atualizado antes do banco), falha ou
 * não acha a conversa. Quem chama faz então as leituras separadas de sempre: a
 * distribuição fica mais lenta, não para.
 */
export async function lerFatosDoEvento(
  admin: Pick<SupabaseClient, "rpc">,
  orgId: string,
  conversationId: string,
): Promise<FatosDoEvento | null> {
  try {
    const { data, error } = await admin.rpc("fn_fatos_do_roteamento", {
      p_org: orgId,
      p_conversation: conversationId,
    });
    if (error) throw new Error(error.message);
    return (data as FatosDoEvento | null) ?? null;
  } catch (err) {
    logger.warn("[routing-worker] leitura única indisponível — usando as leituras separadas", {
      organization_id: orgId,
      conversation_id: conversationId,
      error: err instanceof Error ? err.message.slice(0, 160) : String(err),
    });
    return null;
  }
}
