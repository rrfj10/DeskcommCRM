-- manifest: A fotografia do roteamento lê fatos do mesmo evento em uma consulta; mudanças relevantes acordam pedidos existentes sem criar redistribuição por liberação.
-- A RPC não atribui nem escreve; é exclusiva do service_role e filtra cada relação pelo tenant.
create or replace function public.fn_routing_contexto_do_evento(p_org uuid, p_conversation uuid)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'conv', to_jsonb(c),
    'settings', o.settings,
    'contato', (select jsonb_build_object('is_personal', t.is_personal, 'contact_type', t.contact_type)
                  from public.contacts t where t.organization_id = p_org and t.id = c.contact_id),
    'caso', (select jsonb_build_object('status', a.status, 'closed_at', a.closed_at, 'updated_at', a.updated_at)
               from public.agent_cases a where a.organization_id = p_org and a.conversation_id = c.id
               order by a.created_at desc, a.id desc limit 1),
    'regra', case when p.channel_session_id is null then null else jsonb_build_object(
      'distribution_mode', p.distribution_mode, 'default_assignee_user_id', p.default_assignee_user_id,
      'ai_wait_minutes', p.ai_wait_minutes) end,
    'agentes', case when p.ai_wait_minutes is not null or c.metadata ? 'ia_retomada' then coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'channel', a.channel,
        'is_active', a.is_active, 'paused_at', a.paused_at, 'published_version_id', a.published_version_id,
        'archived_at', a.archived_at, 'priority', a.priority, 'created_at', a.created_at))
      from public.ai_agents a where a.organization_id = p_org and a.archived_at is null), '[]'::jsonb)
      else '[]'::jsonb end,
    'versoes', case when p.ai_wait_minutes is not null or c.metadata ? 'ia_retomada' then coalesce((
      select jsonb_agg(v.id) from public.ai_agent_versions v
        where v.organization_id = p_org and v.channel_session_id = c.channel_session_id and v.status = 'published'), '[]'::jsonb)
      else '[]'::jsonb end)
  from (select id, organization_id, contact_id, channel_session_id, assigned_to_user_id, status,
               metadata, last_inbound_at, sector_id, bot_silenced_until, last_handoff_at,
               active_ai_agent_id, created_at, last_message_at, last_outbound_at, contato_trava_humano
          from public.conversations where organization_id = p_org and id = p_conversation) c
  join public.organizations o on o.id = c.organization_id
  left join public.channel_routing_policies p on p.organization_id = p_org and p.channel_session_id = c.channel_session_id;
$$;
revoke all on function public.fn_routing_contexto_do_evento(uuid,uuid) from public, anon, authenticated;
grant execute on function public.fn_routing_contexto_do_evento(uuid,uuid) to service_role;

-- Um pedido pendente adiantado conserva attempts e metadata. Em processing,
-- só o updated_at muda (trg_event_log_touch); o fechamento cercado pelo claim
-- detecta a mudança e devolve o pedido vencido. Nenhum pedido é criado aqui.
create or replace function public.fn_routing_acordar_pedidos_existentes(p_org uuid, p_conversation uuid default null)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.event_log e set next_attempt_at = case when e.status = 'pending' then now() else e.next_attempt_at end
    where e.organization_id = p_org and e.event_type = 'conversation.routing_requested'
      and (p_conversation is null or e.entity_id = p_conversation)
      and (e.status = 'processing' or (e.status = 'pending' and e.next_attempt_at > now()
        and e.metadata #>> '{last_requeue,reason}' in ('ia_retomada','ia_qualificando')));
$$;
revoke all on function public.fn_routing_acordar_pedidos_existentes(uuid,uuid) from public, anon, authenticated, service_role;
-- Só os gatilhos abaixo executam esta função (como owner); nenhuma RPC humana.

create or replace function public.fn_routing_acordar_por_conversa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Liberar um humano continua sem criar pedido nem antecipar um pedido antigo.
  if old.assigned_to_user_id is not null and new.assigned_to_user_id is null then return new; end if;
  -- Atribuição concluída pelo próprio worker já fecha o pedido nesta rodada.
  if new.assigned_to_user_id is not null then return new; end if;
  perform public.fn_routing_acordar_pedidos_existentes(new.organization_id, new.id);
  return new;
end;
$$;
revoke all on function public.fn_routing_acordar_por_conversa() from public, anon, authenticated;
drop trigger if exists trg_routing_acordar_por_conversa on public.conversations;
create trigger trg_routing_acordar_por_conversa after update of status, sector_id, channel_session_id,
  last_handoff_at, bot_silenced_until, active_ai_agent_id, service_revision, current_demanda_id,
  contato_trava_humano, metadata on public.conversations
for each row when (
  old.status is distinct from new.status or old.sector_id is distinct from new.sector_id
  or old.channel_session_id is distinct from new.channel_session_id
  or old.last_handoff_at is distinct from new.last_handoff_at
  or old.bot_silenced_until is distinct from new.bot_silenced_until
  or old.active_ai_agent_id is distinct from new.active_ai_agent_id
  or old.service_revision is distinct from new.service_revision
  or old.current_demanda_id is distinct from new.current_demanda_id
  or old.contato_trava_humano is distinct from new.contato_trava_humano
  or old.metadata->'ia_retomada' is distinct from new.metadata->'ia_retomada')
execute function public.fn_routing_acordar_por_conversa();

create or replace function public.fn_routing_acordar_por_caso()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op <> 'INSERT' and old.conversation_id is not null then perform public.fn_routing_acordar_pedidos_existentes(old.organization_id, old.conversation_id); end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and (old.organization_id, old.conversation_id) is distinct from (new.organization_id, new.conversation_id)) then
    if new.conversation_id is not null then perform public.fn_routing_acordar_pedidos_existentes(new.organization_id, new.conversation_id); end if;
  end if;
  return null;
end;
$$;
revoke all on function public.fn_routing_acordar_por_caso() from public, anon, authenticated;
drop trigger if exists trg_routing_acordar_por_caso on public.agent_cases;
create trigger trg_routing_acordar_por_caso after insert or delete or update of status, closed_at, conversation_id on public.agent_cases
for each row execute function public.fn_routing_acordar_por_caso();

create or replace function public.fn_routing_acordar_por_configuracao()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare org_novo uuid; org_antigo uuid;
begin
  if tg_table_name = 'organizations' then
    perform public.fn_routing_acordar_pedidos_existentes(new.id);
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if tg_table_name = 'ai_agents' then
      if (old.kind,old.channel,old.is_active,old.paused_at,old.published_version_id,old.archived_at,old.priority,old.created_at)
        is not distinct from (new.kind,new.channel,new.is_active,new.paused_at,new.published_version_id,new.archived_at,new.priority,new.created_at) then return null; end if;
    elsif tg_table_name = 'ai_agent_versions' then
      if (old.status,old.channel_session_id) is not distinct from (new.status,new.channel_session_id) then return null; end if;
    elsif tg_table_name = 'channel_routing_policies' then
      if (old.distribution_mode,old.default_assignee_user_id,old.ai_wait_minutes,old.sector_id,old.has_manager_rule)
        is not distinct from (new.distribution_mode,new.default_assignee_user_id,new.ai_wait_minutes,new.sector_id,new.has_manager_rule) then return null; end if;
    end if;
  end if;
  if tg_op <> 'INSERT' then org_antigo := old.organization_id; end if;
  if tg_op <> 'DELETE' then org_novo := new.organization_id; end if;
  if org_antigo is not null then perform public.fn_routing_acordar_pedidos_existentes(org_antigo); end if;
  if org_novo is not null and org_novo is distinct from org_antigo then perform public.fn_routing_acordar_pedidos_existentes(org_novo); end if;
  return null;
end;
$$;
revoke all on function public.fn_routing_acordar_por_configuracao() from public, anon, authenticated;
drop trigger if exists trg_routing_acordar_por_org on public.organizations;
create trigger trg_routing_acordar_por_org after update of settings on public.organizations
for each row when (old.settings->'routing' is distinct from new.settings->'routing')
execute function public.fn_routing_acordar_por_configuracao();
drop trigger if exists trg_routing_acordar_por_agente on public.ai_agents;
create trigger trg_routing_acordar_por_agente after insert or delete or update of
  kind, channel, is_active, paused_at, published_version_id, archived_at, priority, created_at on public.ai_agents
for each row execute function public.fn_routing_acordar_por_configuracao();
drop trigger if exists trg_routing_acordar_por_versao on public.ai_agent_versions;
create trigger trg_routing_acordar_por_versao after insert or delete or update of status, channel_session_id on public.ai_agent_versions
for each row execute function public.fn_routing_acordar_por_configuracao();
drop trigger if exists trg_routing_acordar_por_policy on public.channel_routing_policies;
create trigger trg_routing_acordar_por_policy after insert or delete or update of distribution_mode, default_assignee_user_id, ai_wait_minutes, sector_id, has_manager_rule on public.channel_routing_policies
for each row execute function public.fn_routing_acordar_por_configuracao();

create or replace function public.fn_routing_acordar_por_contato()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.fn_routing_acordar_pedidos_existentes(new.organization_id, c.id)
    from public.conversations c where c.organization_id = new.organization_id and c.contact_id = new.id;
  return new;
end;
$$;
revoke all on function public.fn_routing_acordar_por_contato() from public, anon, authenticated;
drop trigger if exists trg_routing_acordar_por_contato on public.contacts;
create trigger trg_routing_acordar_por_contato after update of is_personal, contact_type on public.contacts
for each row when (old.is_personal is distinct from new.is_personal or old.contact_type is distinct from new.contact_type)
execute function public.fn_routing_acordar_por_contato();

-- Atribuições manuais e handoffs com dono encerram a espera existente. O
-- recibo do próprio rodízio é excluído: ele já conclui o evento com a ficha.
create or replace function public.fn_routing_acordar_por_atribuicao()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.fn_routing_acordar_pedidos_existentes(new.organization_id, new.conversation_id);
  return null;
end;
$$;
revoke all on function public.fn_routing_acordar_por_atribuicao() from public, anon, authenticated;
drop trigger if exists trg_routing_acordar_por_atribuicao on public.conversation_assignment_events;
create trigger trg_routing_acordar_por_atribuicao after insert on public.conversation_assignment_events
for each row when (new.reason <> 'routing' and new.to_user_id is not null)
execute function public.fn_routing_acordar_por_atribuicao();

notify pgrst, 'reload schema';
