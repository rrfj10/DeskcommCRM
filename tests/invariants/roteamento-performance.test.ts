import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { runRoutingWorker } from "@/lib/routing/worker";
import { pegarTravaDoRoteamento } from "@/lib/routing/trava-da-passada";
import { routingPgSupabase } from "../support/routing-pg-supabase";
import {
  GOV_AGENT_A as atendente,
  GOV_ORG as org,
  GOV_SESSION as channel,
  GOV_CONV_UNASSIGNED as conv,
  GOV_CONTACT_1 as contact,
  seedGov,
} from "./gov-helpers";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const url = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
const pool = new Pool({ connectionString: url, max: 4 });
const q = (sql: string, args: unknown[] = []) => pool.query(sql, args);
let agent: string;
let version: string;
const outroOrg = randomUUID();
const outraConversa = randomUUID();
const outraSessao = randomUUID();
const outroContato = randomUUID();
const noLock = async () => ({
  estado: "sem_conexao" as const,
  viva: () => true,
  liberar: async () => {},
});

beforeAll(async () => {
  seedGov();
  await q(
    "update organizations set settings=jsonb_set(settings,'{routing}','{\"mode\":\"round_robin\"}'::jsonb) where id=$1",
    [org],
  );
  await q(
    "insert into channel_routing_policies(organization_id,channel_session_id,distribution_mode,has_manager_rule) values($1,$2,'round_robin',false)",
    [org, channel],
  );
  agent = (
    await q(
      "insert into ai_agents(organization_id,name,system_prompt,kind,is_active) values($1,'Agente teste','Teste','rag_bot',true) returning id",
      [org],
    )
  ).rows[0].id;
  version = (
    await q(
      `insert into ai_agent_versions(organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status,published_at)
    values($1,$2,1,'Teste','anthropic','claude-sonnet-4-6',$3,'published',now()) returning id`,
      [org, agent, channel],
    )
  ).rows[0].id;
  await q("update ai_agents set published_version_id=$1 where id=$2 and organization_id=$3", [
    version,
    agent,
    org,
  ]);
  await q(
    "insert into organizations(id,slug,legal_name,display_name) values($1,'perf-isolamento','Teste isolado','Teste isolado')",
    [outroOrg],
  );
  await q(
    `insert into channel_sessions(id,organization_id,waha_session_name,webhook_secret_encrypted) values($1,$2,'perf-isolamento','\\x00')`,
    [outraSessao, outroOrg],
  );
  await q("insert into contacts(id,organization_id,display_name) values($1,$2,'Teste')", [
    outroContato,
    outroOrg,
  ]);
  await q(
    "insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'open')",
    [outraConversa, outroOrg, outroContato, outraSessao],
  );
  // Somente os pedidos destas fixtures, no banco descartável deste arquivo.
  await q(
    "update event_log set status='done' where event_type='conversation.routing_requested' and organization_id=$1 and entity_id<>$2",
    [org, conv],
  );
});
afterAll(() => pool.end());

async function suspender(id = conv, orgId = org, processing = false) {
  await q("select fn_request_channel_routing($1,$2)", [orgId, id]);
  await q(
    `update event_log set status=$3,next_attempt_at=now()+interval '6 hours',metadata='{"last_requeue":{"reason":"ia_retomada"}}'
    where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested' and status in ('pending','processing')`,
    [orgId, id, processing ? "processing" : "pending"],
  );
}
async function pedido(id = conv, orgId = org) {
  return (
    await q(
      `select status,next_attempt_at,updated_at,metadata,attempts,(next_attempt_at <= now()) as vencido from event_log
    where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested' order by created_at desc limit 1`,
      [orgId, id],
    )
  ).rows[0];
}
async function tornarAntiga() {
  await q(
    `update conversations set status='ai_handling',assigned_to_user_id=null,assigned_at=null,assignee_kind=null,
    last_handoff_at=null,bot_silenced_until=null,created_at=now()-interval '10 days',last_message_at=null,last_inbound_at=null,last_outbound_at=null,
    metadata=jsonb_build_object('ia_retomada',jsonb_build_object('em',now()-interval '10 days','por','pessoa')) where organization_id=$1 and id=$2`,
    [org, conv],
  );
  await suspender();
  // Um segundo no passado: now() do Postgres tem microssegundos, e o worker
  // compara com o Date do Node, que corta em milissegundos. No mesmo
  // milissegundo o pedido ainda pareceria futuro e a rodada não o pegaria.
  await q(
    "update event_log set next_attempt_at=now()-interval '1 second' where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested' and status='pending'",
    [org, conv],
  );
}

async function clienteEscreve(conversation: string, contato: string) {
  const id = randomUUID();
  await q(
    `insert into messages(id,organization_id,conversation_id,channel_session_id,contact_id,external_id,type,direction,status,sent_via,body,sent_at,metadata)
    values($1,$2,$3,$4,$5,$6,'text','inbound','delivered','crm','Mensagem sintética',clock_timestamp(),'{}')`,
    [id, org, conversation, channel, contato, `perf-${id}`],
  );
}

describe("roteamento com espera adaptativa no banco real", () => {
  it("RPC é exclusiva do serviço e nunca devolve conversa de outro tenant", async () => {
    const { rows } = await q(
      `select has_function_privilege('anon','public.fn_routing_contexto_do_evento(uuid,uuid)','execute') anon,
       has_function_privilege('authenticated','public.fn_routing_contexto_do_evento(uuid,uuid)','execute') authenticated,
       has_function_privilege('service_role','public.fn_routing_contexto_do_evento(uuid,uuid)','execute') service_role,
       fn_routing_contexto_do_evento($1,$2) contexto`,
      [org, outraConversa],
    );
    expect(rows[0]).toEqual({
      anon: false,
      authenticated: false,
      service_role: true,
      contexto: null,
    });
  });
  it("duas sessões disputam a trava; encerrar a primeira libera a próxima", async () => {
    const primeira = await pegarTravaDoRoteamento(url);
    try {
      expect(primeira.estado).toBe("adquirida");
      const segunda = await pegarTravaDoRoteamento(url);
      expect(segunda.estado).toBe("ocupada");
      await segunda.liberar();
      const resumo = await runRoutingWorker({ lock: () => pegarTravaDoRoteamento(url) });
      expect(resumo.metrics.skipped_concurrent_execution).toBe(1);
      expect(resumo.batch_size).toBe(0);
    } finally {
      await primeira.liberar();
    }
    const terceira = await pegarTravaDoRoteamento(url);
    expect(terceira.estado).toBe("adquirida");
    await terceira.liberar();
  });
  it("trava fora do ar não para a distribuição: segue pelo claim por evento", async () => {
    await tornarAntiga();
    const adapter = routingPgSupabase(pool);
    vi.mocked(createAdminClient).mockReturnValue(adapter.client);
    const semBanco = "postgresql://postgres:postgres@127.0.0.1:1/postgres";
    const resumo = await runRoutingWorker({
      fastContext: true,
      adaptiveRetry: true,
      lock: () => pegarTravaDoRoteamento(semBanco),
    });
    expect(resumo.metrics.lock_unavailable).toBe(true);
    expect(resumo.batch_size).toBeGreaterThan(0);
    expect(resumo.errors).toEqual([]);
    expect((await pedido()).status).toBe("pending");
  });
  it("sem mensagens, usa o nascimento; reprograma seis horas e preserva estado e tentativas", async () => {
    await tornarAntiga();
    await suspender(outraConversa, outroOrg);
    const adapter = routingPgSupabase(pool);
    vi.mocked(createAdminClient).mockReturnValue(adapter.client);
    const antes = await pedido();
    const resumo = await runRoutingWorker({ fastContext: true, adaptiveRetry: true, lock: noLock });
    expect(adapter.errors).toEqual([]);
    expect(resumo.metrics.waiting_ia_retomada).toBe(1);
    expect(resumo.metrics.waiting_ia_qualificando).toBe(0);
    const depois = await pedido();
    expect(depois.status).toBe("pending");
    expect(depois.attempts).toBe(antes.attempts);
    expect(new Date(depois.next_attempt_at).getTime() - Date.now()).toBeGreaterThan(21_500_000);
    expect(
      (
        await q(
          "select status,active_ai_agent_id from conversations where organization_id=$1 and id=$2",
          [org, conv],
        )
      ).rows[0].status,
    ).toBe("ai_handling");
    expect(adapter.calls["select:ai_agents"]).toBeUndefined();
    expect(adapter.calls["rpc:fn_routing_contexto_do_evento"]).toBe(1);
  });
  it("handoff sem ai_wait, pausa, política, agente e contato acordam somente o tenant certo", async () => {
    await tornarAntiga();
    await suspender();
    await q("update conversations set last_handoff_at=now() where organization_id=$1 and id=$2", [
      org,
      conv,
    ]);
    expect((await pedido()).vencido).toBe(true);
    const alteracoes: [string, unknown[]][] = [
      [
        "update conversations set bot_silenced_until='infinity' where organization_id=$1 and id=$2",
        [org, conv],
      ],
      ["update ai_agents set paused_at=now() where organization_id=$1 and id=$2", [org, agent]],
      [
        "update channel_routing_policies set ai_wait_minutes=1440 where organization_id=$1 and channel_session_id=$2",
        [org, channel],
      ],
      [
        "update contacts set contact_type='fornecedor' where organization_id=$1 and id=$2",
        [org, contact],
      ],
      [
        "update organizations set settings=jsonb_set(settings,'{routing,mode}','\"load\"') where id=$1",
        [org],
      ],
    ];
    for (const [sql, args] of alteracoes) {
      await suspender();
      await q(sql, args);
      expect((await pedido()).vencido, sql).toBe(true);
      expect((await pedido(outraConversa, outroOrg)).vencido).toBe(false);
    }
    await q("update ai_agents set paused_at=null where organization_id=$1 and id=$2", [org, agent]);
    await q(
      "update channel_routing_policies set ai_wait_minutes=null where organization_id=$1 and channel_session_id=$2",
      [org, channel],
    );
    await q("update contacts set contact_type='cliente' where organization_id=$1 and id=$2", [
      org,
      contact,
    ]);
  });
  it("handoff ocorrido depois da leitura e antes de reagendar não é sobrescrito", async () => {
    await tornarAntiga();
    let disparou = false;
    const adapter = routingPgSupabase(pool, async (op, dados) => {
      if (!disparou && op === "update:event_log" && dados?.status === "pending") {
        disparou = true;
        await q(
          "update conversations set last_handoff_at=now() where organization_id=$1 and id=$2",
          [org, conv],
        );
      }
    });
    vi.mocked(createAdminClient).mockReturnValue(adapter.client);
    await runRoutingWorker({ fastContext: true, adaptiveRetry: true, lock: noLock });
    expect(adapter.errors).toEqual([]);
    expect(disparou).toBe(true);
    const depois = await pedido();
    expect(depois.status).toBe("pending");
    // Relógios do host e do Postgres no Docker podem divergir alguns milissegundos.
    expect(new Date(depois.next_attempt_at).getTime()).toBeLessThan(Date.now() + 1000);
  });
  it("mensagem inbound real desperta o pedido guardado, sem reiniciar tentativas", async () => {
    await tornarAntiga();
    await suspender();
    const antes = await pedido();
    await clienteEscreve(conv, contact);
    expect(await pedido()).toMatchObject({
      status: "pending",
      vencido: true,
      attempts: antes.attempts,
    });
  });
  it("falha no claim conserva o pendente e o orçamento impede novo claim", async () => {
    await tornarAntiga();
    const falha = routingPgSupabase(pool, async (op, dados) => {
      if (op === "update:event_log" && dados?.status === "processing")
        throw new Error("falha sintética");
    });
    vi.mocked(createAdminClient).mockReturnValue(falha.client);
    const resumo = await runRoutingWorker({ fastContext: true, adaptiveRetry: true, lock: noLock });
    expect(resumo.errors).toContain("routing_claim_failed");
    expect((await pedido()).status).toBe("pending");
    await q(
      "update event_log set next_attempt_at=now()-interval '1 second' where organization_id=$1 and entity_id=$2 and status='pending' and event_type='conversation.routing_requested'",
      [outroOrg, outraConversa],
    );
    const lento = routingPgSupabase(pool, async (op) => {
      if (op === "rpc:fn_routing_contexto_do_evento")
        await new Promise((resolve) => setTimeout(resolve, 150));
    });
    vi.mocked(createAdminClient).mockReturnValue(lento.client);
    const limitado = await runRoutingWorker({
      fastContext: true,
      adaptiveRetry: true,
      lock: noLock,
      timeBudgetMs: 100,
    });
    expect(limitado.batch_size).toBe(1);
    // A aplicação não mantém a linha em processing depois do fechamento.
    expect((await pedido()).status).toBe("pending");
    expect((await pedido(outraConversa, outroOrg)).status).toBe("pending");
    await suspender(outraConversa, outroOrg);
  });
  it("recupera o claim abandonado sem perder o pedido", async () => {
    await tornarAntiga();
    await suspender(conv, org, true);
    const adapter = routingPgSupabase(pool);
    vi.mocked(createAdminClient).mockReturnValue(adapter.client);
    const resumo = await runRoutingWorker({
      now: new Date(Date.now() + 6 * 60_000),
      fastContext: true,
      adaptiveRetry: true,
      lock: noLock,
    });
    expect(resumo.metrics.recovered).toBe(1);
    expect(adapter.errors).toEqual([]);
    expect((await pedido()).status).toBe("pending");
  });
});

/** Benchmark opt-in. The original worker is materialized from Git by the documented command. */
it.runIf(process.env.ROUTING_BENCHMARK === "1")(
  "benchmark 1.017 pedidos: base Git versus implementação",
  async () => {
    const caminho = "../../lib/routing/worker-benchmark-base.ts";
    const baseline = (await import(/* @vite-ignore */ caminho))
      .runRoutingWorker as typeof runRoutingWorker;
    const total = 1017;
    await q(
      `insert into attendant_availability(organization_id,user_id,is_available,capacity,capacity_unlimited,schedule)
      values($1,$2,true,5,true,'{}') on conflict(organization_id,user_id) do update set is_available=true,capacity_unlimited=true,schedule='{}'`,
      [org, atendente],
    );
    await q("update event_log set status='done' where event_type='conversation.routing_requested'"); // banco descartável
    await q(
      "update organizations set settings=jsonb_set(settings,'{routing,mode}','\"round_robin\"') where id=$1",
      [org],
    );
    await q(
      "update channel_routing_policies set ai_wait_minutes=1440 where organization_id=$1 and channel_session_id=$2",
      [org, channel],
    );
    await q(
      "update ai_agents set paused_at=null,is_active=true where organization_id=$1 and id=$2",
      [org, agent],
    );
    await q(
      `insert into contacts(organization_id,display_name) select $1,'perf-fixture-'||n from generate_series(1,$2) n`,
      [org, total],
    );
    await q(
      `insert into conversations(organization_id,contact_id,channel_session_id,status,created_at,last_message_at,last_inbound_at,metadata)
    select $1,id,$2,'open',
      now()-case when n<=492 then interval '10 days' else interval '1 hour' end,
      case when n<=112 then null when n<=492 then now()-interval '10 days' else now()-interval '1 hour' end,
      case when n<=112 then null when n<=492 then now()-interval '10 days' else now()-interval '1 hour' end,
      case when n<=624 then jsonb_build_object('ia_retomada',jsonb_build_object('em',now()-case when n<=492 then interval '10 days' else interval '1 hour' end,'por','pessoa')) else '{}'::jsonb end
    from (select id,replace(display_name,'perf-fixture-','')::integer n from contacts where organization_id=$1 and display_name like 'perf-fixture-%') s`,
      [org, channel],
    );
    await q(
      `update conversations c set status='ai_handling' from contacts t where c.organization_id=$1 and t.organization_id=$1 and c.contact_id=t.id and t.display_name like 'perf-fixture-%' and replace(t.display_name,'perf-fixture-','')::integer<=971`,
      [org],
    );
    await q(
      `update conversations c set status='closed' from contacts t where c.organization_id=$1 and t.organization_id=$1 and c.contact_id=t.id and t.display_name in ('perf-fixture-1016','perf-fixture-1017')`,
      [org],
    );
    const fixture = await q(
      `select e.id,e.entity_id,t.id contato,replace(t.display_name,'perf-fixture-','')::integer n
    from event_log e join conversations c on c.id=e.entity_id and c.organization_id=e.organization_id join contacts t on t.id=c.contact_id and t.organization_id=c.organization_id
    where e.organization_id=$1 and e.event_type='conversation.routing_requested' and t.display_name like 'perf-fixture-%' order by n`,
      [org],
    );
    expect(fixture.rows).toHaveLength(total);
    const reset = async () => {
      await q(
        `update event_log e set status='pending',attempts=0,consumed_by='{}',next_attempt_at=null,
      created_at=now()-interval '1 day' + n*interval '1 second',
      metadata=case when n<=624 then jsonb_build_object('last_requeue',jsonb_build_object('reason','ia_retomada'),'espera_pela_ia',jsonb_build_object('desde',now()-interval '2 days','avisada',true))
        when n<=682 then jsonb_build_object('last_requeue',jsonb_build_object('reason','ia_qualificando'),'espera_pela_ia',jsonb_build_object('desde',now())) else '{}'::jsonb end
      from (select e.id,replace(t.display_name,'perf-fixture-','')::integer n from event_log e join conversations c on c.id=e.entity_id and c.organization_id=e.organization_id join contacts t on t.id=c.contact_id and t.organization_id=c.organization_id where e.organization_id=$1 and e.event_type='conversation.routing_requested' and t.display_name like 'perf-fixture-%') s where e.id=s.id`,
        [org],
      );
    };
    const run = async (nome: string, worker: typeof runRoutingWorker, fast: boolean) => {
      await reset();
      const delays: number[] = [];
      const eventosMs: number[] = [];
      let requeues = 0;
      let inicioEvento = 0;
      const calls: Record<string, number> = {};
      const originais = new Set(fixture.rows.map((r) => r.id as string));
      const antigos7d = new Set(fixture.rows.filter((r) => r.n <= 492).map((r) => r.id as string));
      const vistos = new Set<string>();
      let rechecks7d = 0;
      let avaliacoes7d = 0;
      let processed = 0,
        retomadas = 0,
        closed = 0;
      const inicio = Date.now() + 1000;
      const cpu = process.cpuUsage();
      const rssInicial = process.memoryUsage().rss;
      const novos: { tipo: string; id: string; atribuidoEm: number | null }[] = [];
      let novosCriados = false;
      for (let tick = 0; tick < 15; tick++) {
        const adapter = routingPgSupabase(pool, async (op, dados, filtros) => {
          if (op !== "update:event_log") return;
          if (dados?.status === "processing") {
            const id = filtros?.find(([coluna]) => coluna === "id")?.[2];
            if (typeof id === "string" && originais.has(id)) {
              if (antigos7d.has(id)) {
                avaliacoes7d++;
                if (vistos.has(id)) rechecks7d++;
              }
              vistos.add(id);
            }
            inicioEvento = performance.now();
            if (tick === 2 && !novosCriados) {
              novosCriados = true;
              for (const tipo of ["nova", "handoff"]) {
                const id = randomUUID(),
                  c = randomUUID();
                await q(
                  "insert into contacts(id,organization_id,display_name) values($1,$2,'perf-novo')",
                  [c, org],
                );
                await q(
                  "insert into conversations(id,organization_id,channel_session_id,contact_id,status) values($1,$2,$3,$4,'open')",
                  [id, org, channel, c],
                );
                await clienteEscreve(id, c);
                if (tipo === "nova")
                  await q(
                    "update conversations set bot_silenced_until='infinity' where id=$1 and organization_id=$2",
                    [id, org],
                  );
                else
                  await q(
                    "update conversations set last_handoff_at=now() where id=$1 and organization_id=$2",
                    [id, org],
                  );
                novos.push({ tipo, id, atribuidoEm: null });
              }
            }
          } else if (dados?.status === "pending" || dados?.status === "done") {
            if (inicioEvento) eventosMs.push(performance.now() - inicioEvento);
            inicioEvento = 0;
            if (dados.status === "pending") {
              requeues++;
              const meta = dados.metadata as { last_requeue?: { reason?: string } } | undefined;
              if (meta?.last_requeue?.reason === "ia_retomada") retomadas++;
            }
          }
        });
        vi.mocked(createAdminClient).mockReturnValue(adapter.client);
        const t = performance.now();
        const resumo = await worker({
          now: new Date(inicio + tick * 60_000),
          batchSize: 100,
          fastContext: fast,
          adaptiveRetry: fast,
          lock: noLock,
        });
        delays.push(performance.now() - t);
        expect(adapter.errors).toEqual([]);
        processed += resumo.batch_size;
        closed += resumo.outcomes.skipped_conv_missing;
        for (const novo of novos) {
          if (
            novo.atribuidoEm === null &&
            (
              await q(
                "select assigned_to_user_id from conversations where organization_id=$1 and id=$2",
                [org, novo.id],
              )
            ).rows[0]?.assigned_to_user_id
          )
            novo.atribuidoEm = tick - 2;
        }
        for (const [k, v] of Object.entries(adapter.calls)) calls[k] = (calls[k] ?? 0) + v;
      }
      const db = await q(
        `select status,metadata#>>'{last_requeue,reason}' motivo,count(*)::int total from event_log e
      where organization_id=$1 and event_type='conversation.routing_requested' and entity_id=any($2::uuid[]) group by status,motivo order by status,motivo`,
        [org, fixture.rows.map((r) => r.entity_id)],
      );
      const sorted = delays.toSorted((a, b) => a - b);
      const eventosOrdenados = eventosMs.toSorted((a, b) => a - b);
      const quantile = (p: number, valores = sorted) =>
        Number(valores[Math.ceil(valores.length * p) - 1]?.toFixed(2));
      const resultado = {
        nome,
        processed,
        original_distinct_claimed: vistos.size,
        old7d_evaluations: avaliacoes7d,
        old7d_rechecks: rechecks7d,
        retomadas,
        requeues,
        closed,
        event_p50_ms: quantile(0.5, eventosOrdenados),
        event_p95_ms: quantile(0.95, eventosOrdenados),
        event_p99_ms: quantile(0.99, eventosOrdenados),
        sql_adapter_calls: Object.values(calls).reduce((a, b) => a + b, 0),
        calls,
        p50_ms: quantile(0.5),
        p95_ms: quantile(0.95),
        p99_ms: quantile(0.99),
        cpu_us: process.cpuUsage(cpu),
        rss_delta_bytes: process.memoryUsage().rss - rssInicial,
        final: db.rows,
        latencia_novos_minutos_logicos: novos.map(({ tipo, atribuidoEm }) => ({
          tipo,
          atribuidoEm,
        })),
      };
      // Output is a local benchmark of a synthetic, disposable database.
      process.stdout.write(`ROUTING_BENCHMARK ${JSON.stringify(resultado)}\n`);
      expect(db.rows.reduce((a, r) => a + r.total, 0)).toBe(total);
      for (const novo of novos) {
        const n = (
          await q(
            "select count(*)::int n from conversation_assignment_events where organization_id=$1 and conversation_id=$2 and reason='routing'",
            [org, novo.id],
          )
        ).rows[0].n;
        expect(n).toBeLessThanOrEqual(1);
        // Remover somente a carga dos pedidos extras do primeiro ensaio deixa os dois braços comparáveis.
        await q(
          "update event_log set status='done' where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested'",
          [org, novo.id],
        );
        await q("update conversations set status='closed' where organization_id=$1 and id=$2", [
          org,
          novo.id,
        ]);
      }
      return resultado;
    };
    const antes = await run("base", baseline, false);
    const depois = await run("otimizado", runRoutingWorker, true);
    expect(depois.sql_adapter_calls).toBeLessThan(antes.sql_adapter_calls);
    expect(depois.original_distinct_claimed).toBe(total);
    expect(depois.old7d_rechecks).toBeLessThanOrEqual(antes.old7d_rechecks * 0.2);
    expect(depois.latencia_novos_minutos_logicos.every((x) => x.atribuidoEm === 1)).toBe(true);
  },
  120_000,
);
