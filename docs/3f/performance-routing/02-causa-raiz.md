# Causa raiz e hipóteses

## Confirmado no código e no cenário sintético

1. `lib/routing/retomada-da-ia.ts` guarda a distribuição da conversa devolvida à IA sem prazo de parada. Antes da intervenção, a reavaliação era invariavelmente a cada 5 min, inclusive após dias sem atividade. A regra de negócio de manter a IA responsável é necessária. A frequência fixa é a fonte de trabalho repetitivo.
2. `worker.ts` lia a conversa, organização, contato, caso, política, versões e agentes por evento. Se a espera de qualificação vencera e a marca de retomada continuava válida, executava duas vezes a mesma resolução de agente (duas consultas de versões e duas de agentes). A amplificação de chamadas ao REST e ao gateway é coerente com os agrupamentos de produção. A proteção de replay permanece íntegra.
3. A varredura antiga selecionava `created_at ASC LIMIT 100`, independentemente da idade da elegibilidade. Reagendados antigos voltavam à frente dos pedidos sem motivo. O benchmark demonstra starvation concreta: o worker original processou 1.500 tentativas em 15 batidas e os 335 pedidos sem motivo continuavam sem primeira decisão (ver 06).
4. O `claimEvent` antigo conferia apenas `pending`, sem verificar de novo o prazo. Uma concorrência podia adiantar uma leitura vencida. O CAS de fechamento existente em #6020 distingue `updated_at` de `next_attempt_at` (ficha de claim) e já preserva o despertar. Mantido.
5. O scheduler invoca `/api/v1/cron/routing-worker` a cada minuto, timeout 25 s. Antes não havia teto temporal interno, nem exclusão de passada desse worker. A sobreposição é possível, mas não foi medida na VPS. O timeout do curl não é cancelamento do trabalho servidor.

## Correções oficiais já presentes na base selecionada

| Commit | Correção |
|---|---|
| `df9b78f9aa` | Pausa `infinity` conta como silêncio (#5568) |
| `63cd80c4fc` | Teto real de tentativas sem elegível (#3916) |
| `6e495fb589` | Fechamento cercado de pedido tocado durante processamento (#6020) |
| `ea4fdd31e5` | Distribuição de fornecedores configurável por organização |
| `5db38a4181` | Capacidade ilimitada do atendente quando habilitada |

O diff entre a imagem e a base tem 229 linhas alteradas em `lib/routing/worker.ts`; a base também contém alterações de `lib/event-log/drain.ts` e do scheduler. A `upstream/main` medida não trazia alteração adicional direta em `worker.ts` ou `retomada-da-ia.ts` além do que a 3F já tinha (use `git log origin/3f-custom..upstream/main -- lib/routing`). O upstream tem outras mudanças de retomada do cliente e do motor de eventos; nenhuma foi importada automaticamente.

## Hipóteses descartadas ou ainda abertas

- A amostra fornecida não sustenta RAM esgotada, steal de CPU, I/O saturado, bloqueios persistentes ou zumbis como origem primária. Isso não é uma garantia sobre outras janelas da produção.
- Não existe evidência de que todos os 335 eventos sem motivo sejam órfãos: podem simplesmente nunca ter sido reclamados. A prioridade por chegada explica esse caso no ensaio, sem alterar eventos reais.
- `ai_wait_minutes` é o prazo máximo de qualificação por número. Diminuí-lo ou usar o mesmo prazo para retomada alteraria a regra de negócio.
- Não há razão demonstrada para desligar Realtime, Gateway, replay, follow-up, campanhas, IA ou Supabase. A pressão da infraestrutura é a consequência a reavaliar após a homologação.
- A origem das conversas sem mensagens permanece hipótese: o trigger em `conversations` nasce antes da primeira mensagem e há outras portas de criação/reabertura. `created_at` e a marca da devolução são referências válidas; nenhuma conversa é classificada como abandonada.

O POST de presença (`app/api/v1/attendants/presence/route.ts`) escreve apenas `last_heartbeat_at` depois da primeira inserção. O trigger de disponibilidade escuta `is_available`, capacidade, jornada e opção de disponibilidade; o heartbeat periódico, por si, não é prova de uma rajada de wake. A abertura de jornada e mudança real de disponibilidade continuam portas legítimas.
