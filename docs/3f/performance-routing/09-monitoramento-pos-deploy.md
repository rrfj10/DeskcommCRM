# Monitoramento após homologação e futuro deploy

## VPS Ubuntu / nó manager Swarm (somente leitura)

```bash
docker stack services deskcomm --format '{{.Name}} {{.Image}} {{.Replicas}}'
docker stats --no-stream
docker service logs --since 15m --tail 150 deskcomm_scheduler
docker service logs --since 15m --tail 150 deskcomm_app
docker service logs --since 15m --tail 80 deskcomm_runtime
cat /proc/pressure/cpu
free -m
vmstat 1 10
```

A stack pode usar nomes diferentes dos relatados na amostra (`deskcomm_supabase-db` versus `deskcomm_db`). Identificar pelo comando `docker stack services`, selecionar o contêiner correto pela label `com.docker.swarm.service.name` e rodar as consultas **somente leitura**. Exemplo, ajuste `SERVICO_BANCO` ao nome observado.

```bash
SERVICO_BANCO=deskcomm_supabase-db
CONTAINER_BANCO=$(docker ps -q --filter "label=com.docker.swarm.service.name=$SERVICO_BANCO" | head -1)
docker exec -i "$CONTAINER_BANCO" psql -U postgres -d postgres -v ON_ERROR_STOP=1 < 10-consultas-diagnostico.sql
```

O último comando exige o arquivo de diagnóstico no diretório local do operador; para execução de uma estação de trabalho autorizada, encaminhe o arquivo por stdin ao `psql` do contêiner em uma sessão autorizada. Não copie `.env`, tokens ou payloads de mensagens.

## Métricas e decisões

- `routing.worker_run` (auditoria só quando há lote ou erro): `batch_size`, `outcomes`, `errors`, `metrics.duration_ms`, `processed`, `waiting_ia_retomada`, `waiting_ia_qualificando`, `recovered`, `skipped_concurrent_execution`, `time_budget_exhausted`, `context_reads`, `qualification_reused`, `database_calls`, `queue_depth_lower_bound`, `oldest_sampled_age_ms`. O contador histórico `outcomes.waiting_ia_qualificando` continua incluindo as duas esperas; os novos campos `metrics` separam os motivos. O contador de chamadas é a quantidade de transportes HTTP do client da rodada e não inclui as consultas diretas da trava, do acorde de jornada e do portão ocioso. Profundidade é limite inferior da amostra elegível, idade é da amostra. Consultas SQL fornecem a profundidade exata fora do caminho quente.
- Passada ignorada por lock gera log agregado e resposta 200 com `metrics.skipped_concurrent_execution=1`; não gera uma linha de auditoria para cada tick concorrente vazio. Falha ao abrir a trava com URL configurada gera aviso no log e `metrics.lock_unavailable=true`; a distribuição continua pelo claim por evento.
- Janelas de 15 min, 1 h, 24 h. Medir CPU por serviço, PSI de CPU, picos de memória, timeout, progressão da fila sem motivo, idade do pedido elegível mais antigo, pendentes `processing` >5 min, entregas manuais e automáticas, latência de transferência e erros. Comparar com a mesma janela de demanda antes da mudança. Reavaliação sem progressão é sinal de voltar a investigar; ausência de novos pedidos não equivale a conversas perdidas.
- Bloquear avanço de rollout se houver timeout repetido, perda de pedido, atribuição duplicada, regressão de handoff/qualificação, aumento de idade de pedidos humanos ou falha nos gates. A meta P95 <20 s refere-se à execução real do cron; benchmark local sem HTTP não prova a VPS.
