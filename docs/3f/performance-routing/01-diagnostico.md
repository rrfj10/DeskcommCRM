# Diagnóstico da distribuição 3F — 21/12/2026

## Evidência fornecida da VPS

A amostra foi coletada pelo operador, não reproduzida nesta intervenção. VPS Contabo, Swarm, 4 vCPU, 8 GB RAM, aproximadamente 96 GB. CPU do app 141,50%, DB 95,20%, REST 62,28%, gateway 49,59%, worker 18,59% e realtime 8,82%. Pressão de CPU de 35% em 60 s, memória disponível de aproximadamente 4,7 GB, steal 0%, I/O wait 0–3%. Não havia bloqueio relevante relatado no banco nem limites de CPU nos serviços.

Fila `conversation.routing_requested`: 1.017 pendentes, 1.017 conversas, 971 `ai_handling`, 44 `open`, 2 `closed`. Motivos: 624 `ia_retomada`, 58 `ia_qualificando`, 335 sem motivo. Entre as retomadas, 112 sem mensagem, 511 com última mensagem acima de 24 h e 492 acima de 7 dias. Em 60 s, 108 eventos atualizados, 107 reagendados, zero concluídos. Os 9.426 lotes históricos de 100 esperas somam 942.600 processamentos (não são uma medida horária). Cron com `curl -m25` e falhas de timeout.

## Repositório e versão

- Workspace de origem `DeskcommCRM-main`, branch `feature/fila-followups-paginacao`, commit `3a58030e8a1d1deba2128b8a727793af8499e361`, árvore limpa no início.
- Worktree preexistente `DeskcommCRM-3f-custom`, branch `3f-custom` local `732bdab4557693684c3783a42e979994bb0cb21a`, 52 commits atrás de `origin/3f-custom`, árvore limpa. Preservada.
- Remotes `origin` = `rrfj10/DeskcommCRM`; `upstream` = `melgarafael/DeskcommCRM`. Fetch apenas das referências `origin/3f-custom` e `upstream/main`. Base selecionada `84f6e6da9ea65fe0dc25d0dac188c369e98785fb`, head publicado do fork medido no início. Upstream `92f051bc484cd548b8d31f6f1bb4940c24303071`; nenhuma mesclagem.
- Worktree de intervenção `../DeskcommCRM-routing-performance`, branch `fix/3f-routing-worker-performance`.
- O manifesto OCI do digest informado (`sha256:0c80a65cc841b0b87abbfe4fc649864bc686322b2fcaf72c811181b226280995`) responde com `org.opencontainers.image.revision=7de34bf7c5361472f3f40cbee8531073338257b8`, versão `1.130.0`, merge do PR #17. Esse commit é ancestral da base (2.586 commits à frente, incluindo merges oficiais). Portanto a intervenção parte da versão atual do fork, não recompila aquela imagem antiga. Antes de liberar, a diferença integral precisa passar pelos gates do fork.
- A API de pacotes GHCR respondeu 403 por falta de escopo; a leitura de manifesto por Buildx funcionou sem solicitar credenciais.

No macOS, de uma árvore do repositório:

```bash
git status --short --branch
git worktree list
git rev-list --left-right --count 3f-custom...origin/3f-custom
git rev-list --left-right --count 7de34bf7c5361472f3f40cbee8531073338257b8...origin/3f-custom
docker buildx imagetools inspect ghcr.io/rrfj10/deskcommcrm@sha256:0c80a65cc841b0b87abbfe4fc649864bc686322b2fcaf72c811181b226280995 --format '{{json .Image.Config.Labels}}'
```

Na VPS, apenas leitura futura, use o roteiro de [monitoramento](09-monitoramento-pos-deploy.md) e as [consultas SQL](10-consultas-diagnostico.sql). Nenhum acesso à VPS ou alteração nela foi realizado.

Na sincronização de 23/12/2026 o oficial já usava 9788–9791; a migration passou a `20261223143000_9794_routing_contexto_e_despertar.sql` (mesmo corpo, idempotente).

A régua de migrations mediu o número 9787 em um PR oficial aberto (#6784). Como esta migration ainda é somente local, foi renumerada para `20261221165300_9788_routing_contexto_e_despertar.sql` com o mesmo SQL e apêndice. Revalidar contra a `upstream/main` antes de publicação porque as cabeças dos PRs mudam.
