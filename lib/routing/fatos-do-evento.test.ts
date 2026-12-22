import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A LEITURA ÚNICA DECIDE IGUAL ÀS LEITURAS SEPARADAS.
 *
 * O worker REAL roda duas vezes sobre os mesmos dados: com a função do banco e
 * sem ela. O que ele grava no pedido tem de ser idêntico; o que muda é quantas
 * vezes vai ao banco.
 */
vi.mock("@/lib/env", () => ({ env: {} }));
const cliente = vi.hoisted(() => ({ atual: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente.atual }));
// Quem pode receber é lido à parte, igual nos dois caminhos.
vi.mock("@/lib/routing/eligibles", async (original) => ({
  ...(await original<typeof Elegiveis>()),
  loadEligibleAttendants: async () => [],
}));

import type * as Elegiveis from "@/lib/routing/eligibles";
import { logger } from "@/lib/logger";
import { marcaDeRetomada } from "@/lib/routing/retomada-da-ia";
import { runRoutingWorker } from "@/lib/routing/worker";

const AGORA = new Date("2026-12-21T12:00:00.000Z");
const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
const NUMERO = "33333333-3333-4333-8333-333333333333";
const VERSAO = "44444444-4444-4444-8444-444444444444";

type Linha = Record<string, unknown>;
interface Cenario {
  conversa?: Linha;
  contato?: Linha;
  caso?: Linha | null;
  regra?: Linha | null;
  agentes?: Linha[];
}
type LeituraUnica = "ok" | "erro" | "ausente" | "vazia";

const AGENTE = {
  id: "55555555-5555-4555-8555-555555555555",
  kind: "rag_bot",
  channel: null,
  is_active: true,
  paused_at: null,
  published_version_id: VERSAO,
  archived_at: null,
  priority: 1,
  created_at: "2026-01-01T00:00:00.000Z",
};

async function rodar(cenario: Cenario, leitura: LeituraUnica) {
  const idas: string[] = [];
  const fechamentos: Linha[] = [];
  const conversa: Linha = {
    id: CONVERSA,
    organization_id: ORG,
    contact_id: "contato",
    channel_session_id: NUMERO,
    assigned_to_user_id: null,
    status: "open",
    metadata: {},
    last_inbound_at: null,
    sector_id: null,
    bot_silenced_until: null,
    last_handoff_at: null,
    active_ai_agent_id: null,
    ...cenario.conversa,
  };
  const settings = { routing: { mode: "round_robin" } };
  const contato = { is_personal: false, contact_type: "cliente", ...cenario.contato };
  const regra = cenario.regra ?? null;
  const agentes = cenario.agentes ?? [];
  const versoes = agentes.length ? [VERSAO] : [];
  const tabelas: Record<string, unknown> = {
    conversations: conversa,
    organizations: { settings },
    contacts: contato,
    agent_cases: cenario.caso ?? null,
    channel_routing_policies: regra,
    ai_agent_versions: versoes.map((id) => ({ id })),
    ai_agents: agentes,
  };

  const from = (tabela: string) => {
    let dados: Linha | null = null;
    let status: unknown;
    const executar = () => {
      idas.push(`${dados ? "update" : "select"}:${tabela}`);
      if (tabela !== "event_log") return { data: tabelas[tabela] ?? null, error: null };
      const pedido = { id: "evento", organization_id: ORG, consumed_by: [], attempts: 0 };
      if (!dados) return { data: status === "pending" ? [pedido] : [], error: null };
      if (dados.status !== "processing") {
        fechamentos.push(dados);
        return { data: [pedido], error: null };
      }
      return {
        data: {
          ...pedido,
          updated_at: AGORA.toISOString(),
          next_attempt_at: AGORA.toISOString(),
          payload: { organization_id: ORG, conversation_id: CONVERSA },
          metadata: {},
        },
        error: null,
      };
    };
    const cadeia: Record<string, unknown> = {
      update: (d: Linha) => {
        dados = d;
        return cadeia;
      },
      eq: (campo: string, valor: unknown) => {
        if (campo === "status") status = valor;
        return cadeia;
      },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(executar()).then(ok),
    };
    for (const m of ["select", "lte", "or", "is", "in", "order", "limit", "maybeSingle"])
      cadeia[m] = () => cadeia;
    return cadeia;
  };
  const rpc = async (nome: string, args: Linha) => {
    idas.push(`rpc:${nome}`);
    expect(args).toEqual({ p_org: ORG, p_conversation: CONVERSA });
    if (leitura === "erro") return { data: null, error: { message: "function does not exist" } };
    if (leitura === "vazia") return { data: null, error: null };
    return {
      data: { conversa, settings, contato, caso: cenario.caso ?? null, regra, agentes, versoes },
      error: null,
    };
  };
  cliente.atual = leitura === "ausente" ? { from } : { from, rpc };
  const resumo = await runRoutingWorker({ now: AGORA });
  expect(resumo.errors).toEqual([]);
  // As duas primeiras idas são da varredura, não deste pedido.
  return { outcomes: resumo.outcomes, fechamentos, idas: idas.slice(2) };
}

let aviso: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AGORA });
  aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const devolvida: Cenario = {
  conversa: { metadata: { ia_retomada: marcaDeRetomada("pessoa", AGORA) } },
  agentes: [AGENTE],
};

describe("leitura única do roteamento", () => {
  it.each<[string, Cenario, string]>([
    ["devolvida à IA", devolvida, "waiting_ia_qualificando"],
    [
      "número esperando a IA qualificar",
      { regra: { distribution_mode: null, default_assignee_user_id: null, ai_wait_minutes: 60 }, agentes: [AGENTE] },
      "waiting_ia_qualificando",
    ],
    ["contato pessoal", { contato: { is_personal: true } }, "skipped_contato_pessoal"],
    ["fornecedor", { contato: { contact_type: "fornecedor" } }, "skipped_contato_fornecedor"],
    ["conversa fechada", { conversa: { status: "closed" } }, "skipped_conv_missing"],
    [
      "caso que a IA resolveu",
      { caso: { status: "resolved", closed_at: AGORA.toISOString(), updated_at: AGORA.toISOString() } },
      "skipped_caso_sem_humano",
    ],
    [
      "número em modo manual",
      { regra: { distribution_mode: "manual", default_assignee_user_id: null, ai_wait_minutes: null } },
      "skipped_manual",
    ],
  ])("%s: o mesmo desfecho pelos dois caminhos", async (_nome, cenario, desfecho) => {
    const unica = await rodar(cenario, "ok");
    const separadas = await rodar(cenario, "erro");
    expect(unica.outcomes).toMatchObject({ [desfecho]: 1 });
    expect(unica.outcomes).toEqual(separadas.outcomes);
    expect(unica.fechamentos).toEqual(separadas.fechamentos);
    // Reclamar, ler, fechar.
    expect(unica.idas).toEqual(["update:event_log", "rpc:fn_fatos_do_roteamento", "update:event_log"]);
  });

  it("a conversa devolvida à IA custava nove idas ao banco; agora, três", async () => {
    const separadas = (await rodar(devolvida, "erro")).idas.filter((i) => !i.startsWith("rpc:"));
    expect(separadas).toHaveLength(9);
    expect((await rodar(devolvida, "ok")).idas).toHaveLength(3);
  });

  it.each<LeituraUnica>(["erro", "ausente"])("função com problema (%s): avisa e distribui como antes", async (leitura) => {
    const { outcomes } = await rodar(devolvida, leitura);
    expect(outcomes.waiting_ia_qualificando).toBe(1);
    expect(aviso).toHaveBeenCalledWith(
      expect.stringContaining("leitura única indisponível"),
      expect.objectContaining({ conversation_id: CONVERSA }),
    );
  });

  it("função sem resposta: quem diz se a conversa existe é a leitura direta", async () => {
    const { outcomes, idas } = await rodar(devolvida, "vazia");
    expect(outcomes.waiting_ia_qualificando).toBe(1);
    expect(idas).toContain("select:conversations");
  });
});
