# Estratégia de rollback

1. Desligar `ROUTING_ADAPTIVE_RETRY_ENABLED` no serviço app/stack para que novos reagendamentos retomem o piso de 5 min. Para desfazer a fotografia SQL, desligar `ROUTING_FAST_CONTEXT_ENABLED`. Nenhuma edição de código é necessária. Preservar o cron.
2. Pedidos já adormecidos mantêm `next_attempt_at` até a próxima mudança relevante. Se for necessário encurtá-los imediatamente, o roteiro SQL separado `11-rollback-espera.sql` é somente diagnóstico por padrão. Em janela autorizada, a opção explícita aplica **somente** a antecipação de `next_attempt_at` dos pedidos `ia_retomada` pendentes com mais de 5 min de espera restante, após snapshot local dos IDs e carimbos. Nenhum histórico ou evento é apagado. Validar a contagem e o próximo tick. O retorno a espera maior não é necessário para desfazer essa ação, mas o recibo permite restaurar somente linhas ainda intactas (instruções no script).
3. Se houver regressão funcional com todas flags desligadas, voltar app/worker/scheduler à revisão imutável anterior registrada antes do deploy, via Portainer, preservando specs, volumes, rede, variáveis, réplicas e init. Não substituir um digest conhecido por tag móvel. Manter imagens DB/GW e o schema aditivo. A nova RPC e os gatilhos não exigem dados novos do código anterior. O setup da versão antiga pode reaplicar um baseline antigo e reescrever outras funções; não acionar essa reaplicação automaticamente. Se houver necessidade real de reverter gatilhos da migration, preparar migration compensatória e validar no banco descartável antes de executar (não editar migration anterior).
4. Repetir as verificações pós-deploy e observar recuperação da fila. Em caso de corrupção de dados, tratar como incidente de recuperação com backup validado e aprovar explicitamente um restore; rollback de imagem não implica restauração destrutiva de banco.

Nenhuma dessas operações de produção foi executada nesta intervenção.

A imagem `7de34bf7c5` em produção ainda usa fechamento pelo `updated_at` apenas. Se a reversão precisar voltar especificamente a uma imagem anterior ao #6020, o despertar durante `processing` pode expor novamente esse defeito. Na janela com **app, worker e scheduler pausados**, uma reversão autorizada dessa migration pode desabilitar exclusivamente os novos gatilhos de despertar (sem remover as portas originais):

```sql
begin;
alter table public.conversations disable trigger trg_routing_acordar_por_conversa;
alter table public.agent_cases disable trigger trg_routing_acordar_por_caso;
alter table public.organizations disable trigger trg_routing_acordar_por_org;
alter table public.ai_agents disable trigger trg_routing_acordar_por_agente;
alter table public.ai_agent_versions disable trigger trg_routing_acordar_por_versao;
alter table public.channel_routing_policies disable trigger trg_routing_acordar_por_policy;
alter table public.contacts disable trigger trg_routing_acordar_por_contato;
alter table public.conversation_assignment_events disable trigger trg_routing_acordar_por_atribuicao;
commit;
```

Reabilitar com a mesma lista de `ENABLE TRIGGER` ao retomar a revisão nova, ou aplicar novamente seu apêndice idempotente. Não usar `DISABLE TRIGGER ALL`. Esta é uma contingência de rollback que precisa de aprovação específica e prova em cópia descartável, não uma operação já executada.
