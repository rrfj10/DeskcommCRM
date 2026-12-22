-- manifest: A distribuição lê numa consulta só o que antes pedia em até sete (conversa, organização, contato, caso, regra do número, versões e agentes): `fn_fatos_do_roteamento(p_org, p_conversation)`. Só leitura, `security invoker`, exclusiva do service_role, com a organização filtrada em cada tabela. Idempotente; apêndice igual no `baseline.sql`.
--
-- `agentes` e `versoes` só são montados quando a regra pergunta pela IA: número
-- com espera pela qualificação ou conversa devolvida à IA. Fora disso saem `[]`,
-- e o worker não os lê.
create or replace function public.fn_fatos_do_roteamento(p_org uuid, p_conversation uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $fatos$
  select jsonb_build_object(
    'conversa', to_jsonb(c),
    'settings', o.settings,
    'contato', (
      select jsonb_build_object('is_personal', t.is_personal, 'contact_type', t.contact_type)
        from public.contacts t
       where t.organization_id = p_org and t.id = c.contact_id
    ),
    -- O mais recente, com o mesmo desempate de `motivoDoCasoParaRoteamento`.
    'caso', (
      select jsonb_build_object('status', a.status, 'closed_at', a.closed_at, 'updated_at', a.updated_at)
        from public.agent_cases a
       where a.organization_id = p_org and a.conversation_id = c.id
       order by a.created_at desc, a.id desc
       limit 1
    ),
    'regra', case when p.channel_session_id is null then null else jsonb_build_object(
      'distribution_mode', p.distribution_mode,
      'default_assignee_user_id', p.default_assignee_user_id,
      'ai_wait_minutes', p.ai_wait_minutes
    ) end,
    'versoes', case when p.ai_wait_minutes is null and not coalesce(c.metadata ? 'ia_retomada', false)
      then '[]'::jsonb
      else coalesce((
        select jsonb_agg(v.id)
          from public.ai_agent_versions v
         where v.organization_id = p_org
           and v.channel_session_id = c.channel_session_id
           and v.status = 'published'
      ), '[]'::jsonb) end,
    'agentes', case when p.ai_wait_minutes is null and not coalesce(c.metadata ? 'ia_retomada', false)
      then '[]'::jsonb
      else coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', g.id, 'kind', g.kind, 'channel', g.channel, 'is_active', g.is_active,
                 'paused_at', g.paused_at, 'published_version_id', g.published_version_id,
                 'archived_at', g.archived_at, 'priority', g.priority, 'created_at', g.created_at))
          from public.ai_agents g
         where g.organization_id = p_org and g.archived_at is null
      ), '[]'::jsonb) end
  )
  from (
    select id, organization_id, contact_id, channel_session_id, assigned_to_user_id, status, metadata,
           last_inbound_at, sector_id, bot_silenced_until, last_handoff_at, active_ai_agent_id
      from public.conversations
     where organization_id = p_org and id = p_conversation
  ) c
  join public.organizations o on o.id = c.organization_id
  left join public.channel_routing_policies p
    on p.organization_id = p_org and p.channel_session_id = c.channel_session_id;
$fatos$;

comment on function public.fn_fatos_do_roteamento(uuid, uuid)
  is 'Tudo o que a distribuição precisa ler sobre UMA conversa, numa consulta. Só leitura; exclusiva do service_role. O worker cai nas leituras separadas se ela faltar ou falhar (lib/routing/fatos-do-evento.ts).';

revoke execute on function public.fn_fatos_do_roteamento(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.fn_fatos_do_roteamento(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
