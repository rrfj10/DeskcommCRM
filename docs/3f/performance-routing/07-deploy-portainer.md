# Preparação de publicação e deploy Portainer — somente após autorização

A imagem estável informada é `ghcr.io/rrfj10/deskcommcrm:3f-custom@sha256:0c80a65cc841b0b87abbfe4fc649864bc686322b2fcaf72c811181b226280995`. Registre os digests **de todos os serviços** antes de atualizar. A base da branch está muito à frente desse commit, então o rollout deve considerar também os diffs oficiais intervenientes.

## Imagens

| Imagem | Impacto |
|---|---|
| `deskcommcrm` | Necessária: cron, worker de distribuição, cliente escopado e opções de env. |
| `deskcomm-worker` | O Dockerfile copia o repositório e compartilha `lib`; publicar a mesma revisão para convergência e evitar binários misturados. |
| `deskcomm-setup` | Necessária: contém `supabase/baseline.sql` e aplica antes de atualizar app/worker/scheduler. |
| `deskcomm-scheduler` | O crontab já utiliza 25 s; não há alteração de seu código. Workflow customizado publica a mesma revisão para a confirmação de convergência. |
| `deskcomm-db`, `deskcomm-gw` | Sem alterações de Dockerfiles, configurações ou proteção de replay; manter os conteúdos estáveis/digests equivalentes. |

O CI `.github/workflows/imagens-3f-custom.yml` produz `sha-<7 caracteres>`, `linux/amd64`, valida o Swarm descartável e só depois promove a tag móvel `3f-custom`. Atenção: **push/merge na `3f-custom` pode disparar `PORTAINER_WEBHOOK_SETUP`** e instalar automaticamente. O workflow de PR, limitado por paths, publica candidatas de branches do próprio fork. Para esta mudança no molde da stack, a prova de PR deve ser usada em uma stack descartável antes de qualquer promoção. Não haverá publicação/deploy a partir da máquina de desenvolvimento. Preservar configuração do init/Tini de `deskcomm_runtime`, redes, volumes e healthchecks.

### Valores de homologação

| Variável | Default | Faixa / efeito |
|---|---:|---|
| `ROUTING_FAST_CONTEXT_ENABLED` | `false` | Ativa RPC após migration confirmada. |
| `ROUTING_ADAPTIVE_RETRY_ENABLED` | `false` | Ativa intervalos adaptativos somente com o contexto rápido. |
| `ROUTING_BATCH_SIZE` | `100` | 1–500. Não elevar sem medição. |
| `ROUTING_TIME_BUDGET_MS` | `18000` | 1.000–20.000 ms; margem de fechamento adicional, limitada pelo orçamento do cron. |

No macOS, na worktree isolada (sem publicar):

```bash
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test:unit
corepack pnpm test:db
corepack pnpm test:shell
corepack pnpm build
```

No GitHub, depois da autorização para publicar: revisar diff completo com `origin/3f-custom`, abrir PR, exigir gates e conferir a prova Swarm e a identidade OCI de cada candidata. Usar versão imutável `sha-<commit>` (preferencialmente `@sha256:<digest>`), sem promover `3f-custom` em teste.

No Portainer, depois da aprovação de **deploy**: backup do banco e registro das specs atuais, incluindo replicas e init. Homologar primeiro em stack/banco descartável. A stack template contém as opções como `x-crm-env`; Stacks > Editor > Environment variables deve definir as flags (ou conservar defaults). Em instalação antiga que não tem essas referências no template, gerar a stack atualizada com `deploy/portainer/gerar-stack.py` reutilizando chaves existentes e conferir o diff privado antes de Update the stack. Não regenerar segredos. Alternativamente, em homologação, configurar as flags do serviço app pelo editor de serviço do Portainer. Nunca imprimir/copiar chaves no relatório.

O `deskcomm_setup` da revisão candidata aplica o baseline, pausa os serviços que falam com o banco quando o hash muda, retoma-os e atualiza app/worker/scheduler. Acompanhar logs e aguardar os serviços convergirem. Manter flags desligadas até schema confirmado; habilitar primeiro a fotografia rápida e medir. Habilitar o perfil adaptativo apenas após as provas de despertar em ambiente equivalente (incluindo o gateway e WhatsApp) e autorização operacional.

Na VPS Ubuntu, em terminal do nó manager, somente leitura para a conferência:

```bash
docker stack services deskcomm --format '{{.Name}} {{.Image}} {{.Replicas}}'
docker service ps deskcomm_app --no-trunc
docker service logs --since 10m --tail 100 deskcomm_setup
docker service logs --since 10m --tail 100 deskcomm_runtime
```

Conferir `/` (200) e `/app` sem cookie (307), healthchecks, login, mensagens novas, retenção da IA, handoff, setor, fila/Minhas, follow-up e campanhas em sessão de teste. Não enviar mensagens de prova a contatos reais sem autorização. Ver [monitoramento](09-monitoramento-pos-deploy.md) e [rollback](08-rollback.md).
