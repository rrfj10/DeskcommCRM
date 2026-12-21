---
impacto: nada_mudou
secao: corrigido
titulo: Distribuição evita que pedidos antigos ocupem toda a rodada
---

A fila de atendimento passa a reservar vagas para pedidos antigos e recentes quando está cheia. O worker limita a duração de cada rodada, recupera pedidos interrompidos e evita duas passadas concorrentes quando há conexão direta ao banco. A leitura condensada e os intervalos de retomada progressivos ficam disponíveis para homologação por configuração de infraestrutura, desligados de fábrica. As regras da IA, da qualificação e do atendimento humano continuam valendo.
