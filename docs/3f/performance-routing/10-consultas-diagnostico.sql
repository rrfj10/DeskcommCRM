-- Diagnóstico SOMENTE LEITURA. psql no banco autorizado. Sem conteúdo de mensagens ou PII.
\set ON_ERROR_STOP on
begin read only;
set local statement_timeout = '5s';
select current_setting('server_version') as postgres;
select e.status, coalesce(e.metadata #>> '{last_requeue,reason}', 'sem_motivo') as motivo,
       count(*) as eventos, count(distinct e.entity_id) as conversas,
       count(*) filter (where e.next_attempt_at is null or e.next_attempt_at <= now()) as elegiveis,
       max(now()-e.created_at) as idade_maxima
from public.event_log e where e.event_type='conversation.routing_requested' and e.status in ('pending','processing')
group by 1,2 order by 1,2;

select c.status, count(*) as eventos,
       count(*) filter (where c.last_message_at is null) sem_mensagem,
       count(*) filter (where c.last_message_at < now()-interval '24 hours') acima_24h,
       count(*) filter (where c.last_message_at < now()-interval '7 days') acima_7d
from public.event_log e join public.conversations c on c.id=e.entity_id and c.organization_id=e.organization_id
where e.event_type='conversation.routing_requested' and e.status='pending'
  and e.metadata #>> '{last_requeue,reason}'='ia_retomada'
group by c.status order by c.status;

select count(*) filter (where status='processing' and updated_at < now()-interval '5 min') presos,
       count(*) filter (where status='pending' and (next_attempt_at is null or next_attempt_at<=now())) vencidos,
       max(now()-created_at) filter (where status='pending' and (next_attempt_at is null or next_attempt_at<=now())) mais_antigo_elegivel
from public.event_log where event_type='conversation.routing_requested' and status in ('pending','processing');

select count(*) rodadas, sum((metadata->>'batch_size')::integer) eventos,
       sum((metadata->'metrics'->>'waiting_ia_retomada')::integer) espera_retomada,
       sum((metadata->'metrics'->>'waiting_ia_qualificando')::integer) espera_qualificacao,
       percentile_cont(.95) within group (order by (metadata->'metrics'->>'duration_ms')::double precision) p95_ms,
       sum((metadata->'metrics'->>'database_calls')::integer) chamadas_http,
       count(*) filter (where metadata->'metrics'->>'time_budget_exhausted'='true') orcamento_esgotado
from public.api_audit_log where action='routing.worker_run' and created_at>=now()-interval '1 hour';

-- O pg_stat_statements pode estar em outro schema ou ausente. Apenas agregados,
-- sem textos SQL, parâmetros, usuários ou credenciais. Não confundir acumulado com janela.
select format($q$select
  sum(calls) filter (where query ilike '%%fn_pgrst_recusar_replay_do_gateway%%') replay_gateway,
  sum(calls) filter (where query ilike '%%ai_agent_versions%%') versoes,
  sum(calls) filter (where query ilike '%%ai_agents%%') agentes,
  sum(calls) filter (where query ilike '%%fn_routing_contexto_do_evento%%') contexto_routing
from %I.pg_stat_statements$q$, n.nspname)
from pg_extension x join pg_namespace n on n.oid=x.extnamespace where x.extname='pg_stat_statements' \gexec

select count(*) filter (where wait_event_type='Lock') sessoes_esperando_lock,
       count(*) filter (where state='active') sessoes_ativas
from pg_stat_activity where datname=current_database();
commit;
