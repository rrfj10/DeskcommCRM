-- Não executar em produção sem autorização específica. Por padrão: somente diagnóstico.
-- psql -v APLICAR_ROLLBACK=1 -f 11-rollback-espera.sql somente na janela aprovada,
-- com umask 077 e diretório privado para o recibo local. Não altera histórico.
\set ON_ERROR_STOP on
begin read only;
set local statement_timeout='5s';
select count(*) alvo, min(next_attempt_at) primeiro, max(next_attempt_at) ultimo
from public.event_log where event_type='conversation.routing_requested' and status='pending'
  and metadata #>> '{last_requeue,reason}'='ia_retomada' and next_attempt_at>now()+interval '5 min';
commit;
\if :{?APLICAR_ROLLBACK}
\if :APLICAR_ROLLBACK
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
create temporary table routing_rollback_snapshot on commit drop as
select id,organization_id,next_attempt_at as anterior,now()+interval '5 min' as novo
from public.event_log where event_type='conversation.routing_requested' and status='pending'
  and metadata #>> '{last_requeue,reason}'='ia_retomada' and next_attempt_at>now()+interval '5 min'
for update;
-- Recibo e carimbo depois da mudança, para um CAS de restauração.
create temporary table routing_rollback_receipt on commit drop as
with tocados as (
  update public.event_log e set next_attempt_at=s.novo from routing_rollback_snapshot s
  where e.id=s.id and e.organization_id=s.organization_id and e.status='pending' and e.next_attempt_at=s.anterior
  returning e.id,e.organization_id,e.updated_at
)
select s.*,t.updated_at as atualizado_depois from routing_rollback_snapshot s join tocados t using(id,organization_id);
\copy routing_rollback_receipt to 'routing-rollback-snapshot.csv' csv header
select count(*) as confirmados from public.event_log e join routing_rollback_snapshot s using(id,organization_id) where e.next_attempt_at=s.novo;
commit;
\endif
\endif
-- Para desfazer a antecipação, após nova autorização, importar o CSV em tabela
-- temporária (id uuid, organization_id uuid, anterior timestamptz, novo timestamptz,
-- atualizado_depois timestamptz) e, em transação autorizada, executar:
-- update public.event_log e set next_attempt_at=s.anterior from routing_rollback_restore s
-- where e.id=s.id and e.organization_id=s.organization_id and e.status='pending'
--   and e.event_type='conversation.routing_requested' and e.metadata #>> '{last_requeue,reason}'='ia_retomada'
--   and e.next_attempt_at=s.novo and e.updated_at=s.atualizado_depois;
-- Preferir deixar o próximo tick reavaliar; jamais restaurar carimbos sobre pedidos tocados.
