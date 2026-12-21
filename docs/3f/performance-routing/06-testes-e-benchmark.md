# Testes e benchmark — resultados locais

## Experimento reproduzível

Mac Apple Silicon, Node 22, pnpm 9.15.9, PostgreSQL 15.20 efêmero do gate oficial com `baseline.sql` aplicado duas vezes. O disco virtual do Docker está cheio (30 GB de 30 GB usados), então nesta máquina o harness usou `tmpfs` apenas no diretório de dados do contêiner descartável. Nenhuma imagem, cache ou volume preexistente foi removido. No PostgreSQL 17.12 (imagem `postgres:17-alpine` já disponível), foi aplicada a migration duas vezes sobre tabelas mínimas compatíveis e verificados ACL, leitura por organização e despertar. O pull de `pgvector/pgvector:pg17` falhou por falta de espaço. Isso não equivale ao baseline completo em PG17.

O teste opt-in em `tests/invariants/roteamento-performance.test.ts` executa o worker original da base do fork (`84f6e6da9ea65fe0dc25d0dac188c369e98785fb`) e o worker modificado sobre o mesmo banco efêmero atualizado e a mesma fixture, resetada entre braços. A amostra contém 1.017 pedidos (624 retomadas, 58 qualificação, 335 sem motivo, 492 acima de 7d por data de atividade/nascimento, 112 sem data de mensagem), 971 conversas `ai_handling`, 44 `open`, 2 `closed`. Introduz uma nova conversa e um handoff enquanto o worker executa a terceira batida, com mensagens fictícias realmente inseridas. Os dois braços recebem 15 batidas de um minuto lógico, cada uma limitada a 100 eventos. Não houve espera de 15 minutos reais. O agente e atendente são fixtures, sem conta WhatsApp, modelo remoto ou tráfego de cliente.

**Medição:** o adaptador `routing-pg-supabase.ts` traduz as operações PostgREST do worker em consultas/RPCs ao Postgres real, contando as chamadas. Não há HTTP, Gateway, Sentry ou Realtime nesse adaptador. Uma RPC encapsula várias leituras SQL; a redução aqui é de requisições/round-trips equivalentes, não de cada operação interna do executor PostgreSQL. CPU é `process.cpuUsage` do processo de teste Node, RSS é delta observado (pode diminuir pelo GC), não CPU/memória dos serviços da VPS. P95/P99 de lote com 15 amostras são ambos a maior observação, e variam com carga do Mac. A telemetria de produção precisa ser medida pelo procedimento 09.

| Métrica | Base | Otimizado |
|---|---:|---:|
| Claims de pedidos | 1.500 | 1.019 |
| Pedidos iniciais distintos reclamados | 500 / 1.017 | 1.017 / 1.017 |
| Total de chamadas do adaptador SQL | 16.530 | 3.125 |
| Chamadas por claim | 11,02 | 3,07 |
| Avaliações de conversas >7d | 1.476 | 492 |
| Reavaliações >7d além da primeira | 984 | 0 |
| Reagendamentos totais (inclui espera legítima) | 1.500 | 1.015 |
| Retomadas | 1.500 | 624 |
| Sem motivo restantes | 335 | 0 |
| Eventos de conversas fechadas concluídos | 0 | 2 |
| Nova conversa atribuída após entrada | não em 15 batidas | 1 batida |
| Handoff atribuído após entrada | não em 15 batidas | 1 batida |
| Lote P50 / P95 / P99 (ms) | 956,39 / 4.653,14 / 4.653,14 | 319,87 / 660,32 / 660,32 |
| Evento P50 / P95 / P99 (ms) | 6,86 / 25,58 / 75,53 | 2,30 / 5,23 / 12,32 |
| CPU Node usuário + sistema (s) | 2,906 | 0,962 |
| Delta RSS (bytes) | 4.130.856 | 3.096.720 |

Reduções observadas: 81,1% de chamadas no conjunto e 72,2% por claim. As 984 reavaliações redundantes das conversas com mais de 7 dias caíram para zero na janela simulada (100%). Os 1.017 pedidos originais permaneceram contabilizados (1.015 pendentes legítimos, dois concluídos), e os novos dois foram atribuídos uma vez cada. As metas de engenharia de consultas e reavaliações foram atingidas neste ensaio. Não é promessa de redução equivalente de CPU na VPS. Outras duas execuções locais também deram 16.530 contra 3.125 chamadas e atribuição em uma batida, com tempos absolutos diferentes. Dado completo medido em [benchmark-2026-12-21.json](benchmark-2026-12-21.json).

### Como repetir no macOS (sem produção)

Na raiz da worktree de correção, com Docker local e espaço disponível, materialize a versão original apenas para o teste opt-in. O arquivo temporário não faz parte do patch.

```bash
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
git show 84f6e6da9ea65fe0dc25d0dac188c369e98785fb:lib/routing/worker.ts > lib/routing/worker-benchmark-base.ts
ROUTING_BENCHMARK=1 CONFERENCIA_KIT_RELEASE=v1.166.1 corepack pnpm test:db tests/invariants/roteamento-performance.test.ts
# Depois da execução, remova somente o arquivo temporário worker-benchmark-base.ts.
```

O modo normal da suíte pula o benchmark opt-in e executa os testes de regressão. Para reproduzir no PG17 completo, depois de dispor de espaço, definir `TEST_DB_IMAGE=pgvector/pgvector:pg17`. Para simular tráfego real, executar a rota autenticada pelo scheduler de uma stack Swarm descartável com volumes e imagens candidatas; recolher os percentis, `docker stats`, PSI e consultas do PostgREST/pg_stat_statements em janela idêntica. Não usar a credencial de cron de produção na homologação.

## Provas funcionais

Os testes dirigidos existentes verificam os modos manual, rodízio e carga, IA ativa/desligada e o prazo de qualificação, destino padrão, política de canal, capacidade, fornecedor, liberação, novas mensagens, reabertura, caso pede humano, e fencing #6020. Os testes novos cobrem as fronteiras do perfil adaptativo, datas ausentes/inválidas, fila intercalada com >1.000 pedidos, exclusão por duas sessões PostgreSQL, ACL e isolamento, despertar por handoff/pausa/configuração/contato/inbound, requeue concorrente, erro no claim, orçamento e recuperação. O benchmark mede ausência de duplicidade nas duas atribuições novas. As provas de entrega WhatsApp, campanha/follow-up reais, jornada com setor em espera prolongada e prova visual do fluxo inteiro permanecem critérios de homologação.

- Referência inicial (antes da alteração): 148 testes unitários dirigidos passaram.
- Após as alterações: 710 testes unitários dirigidos em 17 arquivos passaram, incluindo mapa de arquitetura, marca, cron, portão ocioso, cancelamento do transporte e regressões de retomada.
- PostgreSQL 15: instalação e update idempotentes com `ON_ERROR_STOP=1` e conferência de isolamento do kit das três versões (checkout, v1.166.1 e v1.63.0). 97 testes dirigidos aprovados em 8 arquivos com benchmark. Depois, 150 testes aprovados em 14 arquivos (1 benchmark opt-in pulado, já executado separadamente). A expansão inclui setores, hardening, reabertura e a simulação histórica de upgrade 9062. Não se declara a suíte inteira de banco aprovada a partir destes recortes.
- Retomada da validação (mesmo dia): a trava fora do ar deixou de parar a distribuição (ver 04) e ganhou teste próprio. PostgreSQL 15 com instalação e atualização: 108 testes aprovados em 10 arquivos de roteamento, benchmark pulado.
- `test:shell`: os scripts foram executados em partes. No macOS é preciso usar bash 5 (`/opt/homebrew/bin/bash`); com o bash 3.2 do sistema o validador do kit falha por `release_env[@]: unbound variable`, sem relação com esta mudança. Doze scripts falharam no Mac; nove deles passaram em contêiner Linux. `gotrue-modelos-recuperacao` e `atualizacao-pull-policy-do-env-novo` falharam no contêiner, sem as tags do git, com as mesmas falhas na base `84f6e6da9e`.
- Tipos: os 10.719 arquivos de `tsconfig.typecheck.json` conferidos pela API do TypeScript com zero erros. O `pnpm typecheck` em processo único não coube na memória do Mac (8 GB); a conferência foi dividida em partes, com as mesmas opções. ESLint passou nos arquivos alterados.
- `test-db-paralelo-nao-deixa-container` passou depois de usar `tmpfs` (o disco do Docker está cheio) e informar `CONFERENCIA_KIT_RELEASE=v1.166.1`.
- PostgreSQL 17.12: smoke da migration em schema mínimo, duas aplicações e assertions de RPC/tenant/despertar aprovadas. A suíte de banco completa no major 17 não foi executada.
- Diagnóstico SQL 10 e rollback 11 (diagnóstico e modo aplicado sem alvos) executados contra banco vazio descartável. Tipos RPC gerados pelo Supabase CLI 3.0.0 consultando esse banco; somente as duas assinaturas novas foram incorporadas ao arquivo gerado, preservando os contratos de outras tabelas e funções.

## Critérios ainda exigidos para liberar produção

A prova de tela via Playwright e de envio/handoff real não foi concluída no ambiente de desenvolvimento. O disco do Docker impediu a construção das imagens e a imagem PG17 com pgvector, e a diferença grande entre o commit em produção e a base do fork precisa passar pelos gates CI completos. O teste sintético não usa o transporte HTTP; nenhuma redução observada aqui autoriza a promoção da tag estável ou o deploy automático.
