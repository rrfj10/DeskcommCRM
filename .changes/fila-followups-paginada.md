---
impacto: capacidade_nova
secao: alterado
titulo: Tabelas com o mesmo rodapé paginado, a começar pela fila de follow-ups
---

A aba **IA › Follow-ups › Fila** acumulava linhas com "Carregar mais", e a página
crescia sem fim. Agora a lista mostra 20 itens por página (ou 50 ou 100), com
"Mostrando 21–40 de 347" e navegação numerada no rodapé.

As colunas **Fluxo / Promessa**, **Próximo disparo** e **Status** ordenam ao
clique, e a ordem vale para a fila inteira, não só para a página visível. No
celular, a ordem fica num seletor acima da lista. Acima de 20 mil itens por
fonte, a ordem por fluxo ou por status cobre o recorte mais próximo de disparar
e a tela avisa — o total continua sendo o da fila inteira.

A fila abre em **Em andamento**: o que ainda vai disparar, promessas agendadas
incluídas. Cancelados e concluídos continuam a um clique, em "Todos os status".

A API `GET /api/v1/ai/followups/queue` ganhou o modo página (`page`, `order_by`,
`order_dir`, com `meta.total` e `meta.total_pages`) e o status `live`. Sem
`page`, a paginação por cursor continua igual.

O mesmo rodapé passou a valer nas demais listas: contatos, empresas, pessoas,
propostas, importações, chamadas, ouvidoria, lançamentos financeiros, equipe,
convites, atendentes, tokens de API, etiquetas, links rastreáveis, captações de
webhooks, inscrições de cadências, campanhas da Meta, LGPD, comandas, contratos
de honorários, execuções do agente, empresas da prospecção, explorador de dados
e, no painel da plataforma, usuários, organizações, incidentes, administradores,
auditoria, uso por empresa e clientes da cobrança.
Onde a origem informa o total, o rodapé mostra "Mostrando x–y de N" e páginas
numeradas; onde só há cursor (auditoria, LGPD da plataforma, lista do funil), ele
navega pelas páginas sem inventar um total. Relatórios, métricas e listas em
edição (itens de comanda e de proposta) ficaram como estavam.

Três listas cortavam dados sem avisar e agora mostram tudo: as execuções do
agente (só as 25 mais recentes), as comandas (50) e os contratos de honorários
(200). As rotas `GET /api/v1/financeiro/comandas` e
`GET /api/v1/honorarios/contratos` ganharam o modo página (`page`, `per_page`,
com `meta.total`); sem `page`, respondem como antes.
