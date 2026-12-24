import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoDeAgente } from "@/lib/ai/agents/agente-da-conversa";
import type { Database } from "@/lib/database.types";
import type { RegraDoNumero } from "./decide";

type Conversa = Database["public"]["Tables"]["conversations"]["Row"];
export type ConversaDoRoteamento = Pick<
  Conversa,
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
  | "created_at"
  | "last_message_at"
  | "last_outbound_at"
  | "contato_trava_humano"
>;

export interface ContextoDoEvento {
  conv: ConversaDoRoteamento;
  settings: { routing?: unknown } | null;
  contato: { is_personal: boolean; contact_type: string | null } | null;
  caso: { status: string; closed_at: string | null; updated_at: string | null } | null;
  regra: RegraDoNumero | null;
  agentes: CandidatoDeAgente[];
  versoes: string[];
}

/** Uma fotografia por evento, depois do claim. Não mantém dados de outros eventos em cache. */
export async function carregarContextoDoEvento(
  admin: SupabaseClient,
  orgId: string,
  conversationId: string,
): Promise<ContextoDoEvento | null> {
  const { data, error } = await admin.rpc("fn_routing_contexto_do_evento", {
    p_org: orgId,
    p_conversation: conversationId,
  });
  if (error) throw new Error("routing_context_failed");
  return data as ContextoDoEvento | null;
}
