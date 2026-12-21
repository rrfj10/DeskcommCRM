# Alterações da branch

| Arquivo/área | Alteração e motivo |
|---|---|
| `lib/routing/worker.ts` | Exclusão de passada, orçamento, recuperação limitada, fila justa, claim com prazo revalidado, leitura opcional condensada, memo por evento, desfechos agregados. |
| `lib/routing/contexto-do-evento.ts` | Contrato da RPC de fotografia sem cache global. |
| `lib/routing/trava-da-passada.ts` | Sessão PostgreSQL exclusiva, fechada mesmo após erro. |
| `lib/routing/qualificacao-da-ia.ts` | Regra compartilhada de contexto e saída antecipada quando handoff, pausa ou humano dispensam a pergunta. |
| `lib/routing/retomada-da-ia.ts` | Intervalo de homologação por última atividade, separado de `ai_wait_minutes`. |
| `lib/supabase/admin.ts` | Cliente escopado por rodada, prazo para chamadas e contador de transporte. Clientes comuns seguem singleton. |
| `app/api/v1/cron/routing-worker/route.ts` | Orçamento desconta a preparação da rota; auditoria por rodada com métricas. |
| `supabase/migrations/` e `supabase/baseline.sql` | RPC `fn_routing_contexto_do_evento` exclusiva de `service_role`; gatilhos que acordam pedidos existentes quando fatos de roteamento mudam. Sem DDL destrutivo ou atualização em massa de eventos na instalação. |
| `.env.example`, `lib/env.ts`, `deploy/portainer/stack.yml` | Opções com defaults, repassadas à stack. |
| `tests/invariants/roteamento-performance.test.ts`, `lib/routing/performance.test.ts`, `tests/support/` | Provas DB/concorrência, regressões e benchmark reproduzível. |
| `docs/architecture/roteamento-por-canal.architecture.json` e documentação desta pasta | Mapa vivo e operação. |

### Portas de despertar

A mensagem nova, abertura de jornada, disponibilidade/capacidade, reabertura, política por número e caso que pede pessoa já chamam os mecanismos canônicos. A migration acrescenta o despertar **de pedidos já vivos** por mudança relevante na conversa (handoff, pausa, setor, canal, stickiness, revisão de serviço/demanda, fechamento, marca), caso, configuração da organização, agente, versão publicada, política, contato e recibo de atribuição manual/handoff. Um recibo `routing` do próprio worker não toca de novo seu pedido. Liberar não cria pedido. Se o pedido estiver em processamento, mantém a ficha e toca `updated_at`; o fechamento detecta e o devolve vencido. Se estiver esperando, antecipa a elegibilidade. Não há novos pedidos por estes gatilhos, nem chamadas HTTP no banco.

### Living System Checklist — distribuição (núcleo)

1. Entrada: `fn_request_channel_routing` e gatilhos da migration, com `organization_id` da linha e fila durável.
2. Saída: `fn_channel_routing_claim`, programação em `event_log`, adoção de lead, aviso em `agent_inbox_items`.
3. Registro: `routing.worker_run` em `api_audit_log`, `event_log.metadata.last_requeue/outcome`, `conversation_assignment_events` e logs estruturados.
4. Visibilidade: Inbox (Minhas/Fila) e Central recebem atribuição/avisos existentes; métricas de infraestrutura ficam no log e audit por rodada, consultáveis no runbook 09. Não há nova tela de métricas nesta intervenção.
5. Porta: Inbox e Central já cadastrados no catálogo de navegação; ações de Administração/Atendimento continuam as mesmas.
6. Anti-morte: wake imediato para próxima rodada, prazo finito de reavaliação, recuperação de claim e cron, além das portas de distribuição existentes.
7. Configuração: `ai_wait_minutes`, modo, equipe, política e horários continuam nas configurações do CRM; flags de infraestrutura em env/Portainer (ver 07).
8. Continuidade: handoff nativo continua emitindo pedido e contexto; retorno ao automático continua mantendo o agente. O relógio não fecha a conversa.
9. Laço: novo fato adianta `next_attempt_at`; falha reprograma ou reaper recupera; saturação reserva vagas para pedido recente, antigo e vencido. Avisos e operadores continuam o mesmo fluxo.
10. Mapa: `docs/architecture/roteamento-por-canal.architecture.json` atualizado com as arestas da fila, fotografia e retorno.

Destino: núcleo. A distribuição comum existe mesmo com zero extensões; as mudanças são do processamento de pedidos já existentes e da sua infraestrutura.
