# Arquitetura anterior — base do fork

```mermaid
flowchart LR
  M[Entrada e mudanças da conversa] --> T[Triggers e fn_request_channel_routing]
  T --> E[(event_log pending)]
  S[Scheduler a cada minuto] --> R[Next cron routing-worker]
  R --> Q[created_at ASC limite 100]
  Q --> C[Claim CAS]
  C --> P[PostgREST: conversa / org / contato / caso / policy]
  P --> A[Leitura de versões e agentes]
  A --> B{Qualificação ou retomada?}
  B -->|retomada| W[Reagendar em 5 min]
  W --> E
  B -->|qualificação| V[Guardar até prazo]
  V --> E
  B -->|elegível| H[fn_channel_routing_claim]
  H --> I[Inbox / Central / leads]
```

- **Entrada**: criação de conversa aberta (migration 0040/0482), mensagem inbound nova (9347), reabertura, política e disponibilidade (`fn_wake_channel_routing`), caso pede equipe e vaga liberada (9660), e `acorde-da-jornada.ts` na abertura da jornada. `lib/agent-engine/agent/human-handoff.ts` pede roteamento explicitamente quando a política automática vale.
- **Atendimento**: o motor usa a marca `metadata.ia_retomada`, `last_handoff_at`, `active_ai_agent_id` e `bot_silenced_until`. O worker respeita a resolução compartilhada `resolverAgenteDaConversa`, o caso mais recente, contato pessoal/fornecedor, modo manual, destino padrão, setores, jornada e disponibilidade.
- **Regras de negócio**: `decide.ts` escolhe menor carga/rodízio, entrega direta, ou espera. `eligibles.ts` lê capacidade e jornada. `fn_channel_routing_claim` revalida dono/canal/participação/capacidade e serializa a atribuição. O dono pode receber os leads sem dono do mesmo contato.
- **Retorno e encerramento**: retorno ao automático conserva a marca; entrega humana usa `last_handoff_at`; encerramento/reabertura mudam o pool de estados; o worker só finaliza o pedido durável ou o reprograma. Liberar uma conversa não cria pedido de redistribuição na mesma transação. As mensagens não são alteradas.
- **Outros drenos**: `lib/event-log/drain.ts`, `drain-loop.ts` e `workers/agent-worker/main.ts` executam as famílias registradas no dreno geral, separadas de `conversation.routing_requested`. `lib/relogio/executar.ts` também chama `runRoutingWorker`; por isso a trava foi colocada na função comum, e não só no handler HTTP. Follow-up e campanhas mantêm seus consumidores.
