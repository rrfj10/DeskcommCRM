# Arquitetura implementada para homologação

```mermaid
flowchart LR
  M[Mensagem / handoff / pausa / configuração] --> T[Despertar pedido existente]
  T --> E[(event_log durável)]
  S[Scheduler ou relógio] --> L[Trava PostgreSQL por sessão]
  L --> Q[Fila antiga / recente / elegibilidade]
  Q --> C[Claim CAS vencido]
  C --> R[RPC service_role: fotografia do evento]
  R --> D{Decisão de distribuição existente}
  D -->|retomada| B[5 a 360 min, se habilitado]
  D -->|qualificação| W[Prazo do número]
  B --> F[Fechamento cercado pela ficha e updated_at]
  W --> F
  F --> E
  D -->|atribuir| H[Revalidar ficha e claim canônico]
  H --> I[Inbox / Central / lead / auditoria]
  E --> L
```

A fotografia SQL é fresca por claim e usa os mesmos filtros por organização. A decisão de agentes e de caso permanece em TypeScript puro, compartilhada com o caminho original. Nenhuma lista de agentes, políticas ou disponibilidade é guardada entre eventos. A qualificação é memoizada apenas durante a decisão do mesmo evento (inclusive no caminho tradicional). O candidato humano ainda passa pela RPC transacional canônica. A leitura rápida adicional da ficha evita fazer o claim de atribuição se um despertar já invalidou a fotografia; a RPC canônica continua sendo a autoridade final sobre dono/elegibilidade. Existe uma janela estreita entre essa leitura e o claim para mudanças que não invalidam a atribuição canônica; não se promete serialização global de configuração e atribuição.

| Inatividade (último fato válido entre criação, mensagem inbound/outbound e devolução) | Espera candidata |
|---|---:|
| Até 1 h | 5 min |
| Até 6 h | 15 min |
| Até 24 h | 30 min |
| Até 72 h | 60 min |
| Até 168 h | 180 min |
| Acima de 168 h | 360 min |

Somente quando `ROUTING_FAST_CONTEXT_ENABLED=true` e `ROUTING_ADAPTIVE_RETRY_ENABLED=true`. Conversas com setor definido ou trava humana do contato mantêm 5 min até comprovar também os caminhos de mudança de membros/módulo e de comando do contato. O perfil de minutos é injetável nos testes, com limites de 5–360 min. Data ausente/inválida mantém o piso; conversa sem mensagens usa nascimento e marca da retomada. Nenhuma mudança em prazo de qualificação, encerramento, reabertura, responsável, campanhas ou mensagens por inatividade.

A sessão direta `pg.Client` mantém `pg_try_advisory_lock` sem transação aberta, termina em `finally` e perde a trava se a conexão morrer. É necessária conexão direta, como a stack Portainer fornece. Com URL configurada e falha ao abrir a trava, a rodada segue pelo claim por linha e marca `metrics.lock_unavailable=true`: a trava poupa trabalho repetido, não é ela que impede atribuição dupla. Perder a trava no meio da rodada interrompe novos claims. Sem URL também permanece o claim por linha, degradando a exclusão entre passadas. Nunca usar URL de pooler em modo transaction para esta trava.

Quando a fila cabe no lote, preserva a ordem de chegada. Sob saturação, intercala três janelas determinísticas (criação, toque recente, elegibilidade), deduplica IDs e alterna a primeira janela pelo minuto. O orçamento de 18 s impede novos claims; o client escopado cancela requisições depois da margem adicional de 2 s. O reaper recupera claims antigos em lotes limitados a 20% do tamanho da rodada. Não há paralelismo de decisões de atribuição; as duas consultas adicionais da seleção saturada podem rodar em paralelo.
