/**
 * `fn_fatos_do_roteamento` (migration 9790) — o SQL devolve o mesmo que as
 * leituras separadas do worker, só para o serviço e só da própria organização.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

import { runRoutingWorker } from "@/lib/routing/worker";
import { createAdminClient } from "@/lib/supabase/admin";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import {
  GOV_AGENT_A as ana,
  GOV_CONTACT_1 as contato,
  GOV_CONV_UNASSIGNED as conversa,
  GOV_ORG as org,
  GOV_SESSION as channel,
  seedGov,
} from "./gov-helpers";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
const avisos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logger: { warn: avisos, error: vi.fn() } }));

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);
const fatos = async (o: string, c: string) =>
  (await query("select public.fn_fatos_do_roteamento($1,$2) as f", [o, c])).rows[0].f as Record<string, unknown> | null;

let agente: string;
let versao: string;

beforeAll(async () => {
  seedGov();
  await query(
    `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing}','{"mode":"round_robin"}') where id=$1`,
    [org],
  );
  await query("delete from channel_routing_policies where organization_id=$1", [org]);
  await query(
    `insert into attendant_availability(organization_id,user_id,is_available,capacity,schedule)
       values($1,$2,true,20,'{}') on conflict(organization_id,user_id) do update set is_available=true,capacity=20,schedule='{}'`,
    [org, ana],
  );
  agente = (
    await query(
      "insert into ai_agents(organization_id,name,system_prompt,kind,is_active) values($1,'Agente','x','rag_bot',true) returning id",
      [org],
    )
  ).rows[0].id;
  versao = (
    await query(
      `insert into ai_agent_versions(organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status,published_at)
         values($1,$2,1,'x','anthropic','m',$3,'published',now()) returning id`,
      [org, agente, channel],
    )
  ).rows[0].id;
  await query("update ai_agents set published_version_id=$1 where id=$2", [versao, agente]);
});
afterAll(() => pool.end());

describe("fn_fatos_do_roteamento", () => {
  it("só o serviço executa", async () => {
    const { rows } = await query(
      `select r, has_function_privilege(r,'public.fn_fatos_do_roteamento(uuid,uuid)','execute') as pode
         from unnest(array['anon','authenticated','service_role']) r order by r`,
    );
    expect(rows).toEqual([
      { r: "anon", pode: false },
      { r: "authenticated", pode: false },
      { r: "service_role", pode: true },
    ]);
  });

  it("conversa de outra organização não sai", async () => {
    expect(await fatos(org, conversa)).not.toBeNull();
    expect(await fatos(randomUUID(), conversa)).toBeNull();
  });

  it("os agentes só vêm quando a regra pergunta pela IA", async () => {
    await query("update conversations set metadata='{}' where id=$1", [conversa]);
    expect(await fatos(org, conversa)).toMatchObject({
      conversa: { id: conversa, contact_id: contato, channel_session_id: channel },
      settings: { routing: { mode: "round_robin" } },
      contato: { is_personal: false },
      regra: null,
      agentes: [],
      versoes: [],
    });
    await query(
      `update conversations set metadata=jsonb_build_object('ia_retomada',jsonb_build_object('em',now(),'por','pessoa')) where id=$1`,
      [conversa],
    );
    const lidos = await fatos(org, conversa);
    expect(lidos?.versoes).toEqual([versao]);
    expect(lidos?.agentes).toEqual(expect.arrayContaining([expect.objectContaining({ id: agente })]));
  });

  it("o worker usa a leitura única e guarda a conversa que foi devolvida à IA", async () => {
    await query(
      `update conversations set status='open', assigned_to_user_id=null, assigned_at=null, assignee_kind=null,
         last_handoff_at=null, bot_silenced_until=null,
         metadata=jsonb_build_object('ia_retomada',jsonb_build_object('em',now(),'por','pessoa')) where id=$1`,
      [conversa],
    );
    await query("delete from event_log where event_type='conversation.routing_requested'");
    await query("select public.fn_request_channel_routing($1,$2)", [org, conversa]);
    const adapter = routingPgSupabase(pool);
    vi.mocked(createAdminClient).mockReturnValue(adapter.client as never);

    const resumo = await runRoutingWorker({ now: new Date(Date.now() + 1000) });

    expect(adapter.errors).toEqual([]);
    expect(resumo.errors).toEqual([]);
    expect(resumo.outcomes.waiting_ia_qualificando).toBe(1);
    // Nenhuma volta silenciosa às leituras separadas.
    expect(avisos).not.toHaveBeenCalled();
  });
});
