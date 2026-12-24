#!/usr/bin/env bash
# Roda a cada deploy/webhook. Conflitos do Swarm têm retry limitado e "Pronto"
# só aparece depois da convergência dos serviços. Não faz rollback de schema.
set -euo pipefail

die() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }
sql() { PGCONNECT_TIMEOUT=5 psql "$URL" -tAc "$1" | tr -d '[:space:]'; }

# Só repetimos a disputa de versão do Swarm. Erros de autenticação, imagem
# ausente ou daemon indisponível não viram sucesso nem entram em laço infinito.
swarm_com_retry() {
  local tentativa saida rc
  for tentativa in 1 2 3 4 5; do
    rc=0
    saida="$(docker service "$@" 2>&1)" || rc=$?
    if [ "$rc" = 0 ]; then
      [ -z "$saida" ] || printf '%s\n' "$saida"
      return 0
    fi
    if [ "$tentativa" = 5 ] || ! grep -qi 'update out of sequence' <<<"$saida"; then
      printf '%s\n' "$saida" >&2
      return "$rc"
    fi
    echo "Swarm ocupado; repetindo a operação ($tentativa/5)" >&2
    sleep "$tentativa"
  done
}

# Rodadas de 5 s que a retomada e a troca de imagem esperam por um serviço.
# Precisa cobrir a maior carência (start_period) da stack mais uma rodada do
# healthcheck: o worker leva ~2 min só para compilar e tem 300 s de carência.
# Com o padrão de 60 rodadas (300 s), o setup desistia de um worker que ainda
# estava dentro da carência e saía sem instalar o observador.
ESPERA_DE_SUBIDA=90

aguardar_replicas() {
  local servico="$1" desejadas="$2" i estado replicas linhas
  for i in $(seq 1 "${3:-60}"); do
    estado="$(docker service inspect --format '{{if .UpdateStatus}}{{.UpdateStatus.State}}{{end}}' "$servico")" || return 1
    if [ "$desejadas" != 0 ]; then
      case "$estado" in
        paused|rollback_*) echo "ERRO: $servico terminou em $estado" >&2; return 1 ;;
      esac
    fi
    linhas="$(docker service ls --filter "name=$servico" --format '{{.Name}} {{.Replicas}}')" || return 1
    replicas="$(awk -v s="$servico" '$1 == s {print $2}' <<<"$linhas")"
    if [ "$replicas" = "$desejadas/$desejadas" ] && [ "$estado" != updating ]; then
      return 0
    fi
    sleep 5
  done
  echo "ERRO: $servico não convergiu para $desejadas/$desejadas" >&2
  return 1
}

retomar() {
  local par s replicas pendentes="" falhou=0
  for par in $PAUSADOS; do
    s="${par%:*}"; replicas="${par##*:}"
    if swarm_com_retry scale --detach "$s=$replicas" >/dev/null && aguardar_replicas "$s" "$replicas" "$ESPERA_DE_SUBIDA"; then
      :
    else
      echo "ERRO: não foi possível restaurar $s para $replicas réplicas; confira o serviço no Portainer" >&2
      pendentes="$pendentes $par"
      falhou=1
    fi
  done
  PAUSADOS="$pendentes"
  return "$falhou"
}

pausar() {
  local s replicas
  for s in $QUEM_PAUSA; do
    replicas="$(docker service inspect --format '{{.Spec.Mode.Replicated.Replicas}}' "$s")" || return 1
    case "$replicas" in ''|*[!0-9]*) echo "ERRO: réplicas inválidas para $s" >&2; return 1 ;; esac
    PAUSADOS="$PAUSADOS $s:$replicas"
    swarm_com_retry scale --detach "$s=0" >/dev/null || return 1
    aguardar_replicas "$s" 0 || return 1
  done
}

finalizar() {
  local rc=$?
  trap - EXIT
  if ! retomar; then rc=1; fi
  exit "$rc"
}

# Sem ON_ERROR_STOP: ele pararia no primeiro "já existe" e pularia o apêndice,
# onde estão as migrations novas. Sem ele, quem acusa falha é o filtro de erros.
reaplicar() {
  local passada rc saida erros=""
  for passada in 1 2 3; do
    rc=0
    saida="$(psql "$URL" -q -f "$BASELINE" 2>&1)" || rc=$?
    erros="$(printf '%s\n' "$saida" | grep -iE 'ERROR|FATAL' | grep -viE "$ERROS_BENIGNOS" || true)"
    [ "$rc" -eq 0 ] && [ -z "$erros" ] && return 0
    [ "$rc" -ne 0 ] || grep -qiE "$ERROS_DE_DISPUTA" <<<"$erros" || break
    [ "$passada" = 3 ] || { echo "Banco ocupado, aplicando de novo"; sleep $((passada * 10)); }
  done
  printf '%s\n' "$erros" | awk 'NF && ++i <= 20' >&2
  return 1
}

# As funções de cifra leem a chave do banco, não do ambiente. Sem a linha, nenhum
# segredo é gravado e contato é salvo sem CPF. Vale ensure_encryption_key, do kit.
semear_chaves() {
  psql "$URL" -v ON_ERROR_STOP=1 -q -v cifra="$NUVEMSHOP_OAUTH_ENCRYPTION_KEY" -v cpf="$CPF_ENCRYPTION_KEY" <<'SQL'
insert into private.app_secrets (name, value)
values ('nuvemshop_oauth_key', :'cifra'), ('cpf_key', :'cpf')
on conflict (name) do update set value = excluded.value, updated_at = now();
SQL
}

# >>> gotrue — bloco que tests/shell/portainer-setup-smtp.test.sh extrai e roda sozinho
# ── O que as telas decidem chega ao serviço de login ────────────────────────
#
# O GoTrue self-hosted NÃO tem API de configuração: SMTP e DISABLE_SIGNUP moram
# no env do processo. Duas formas que NÃO servem, e por quê:
#
#   - o molde apontar para `supabase-mail`: o serviço não existe nesta stack, e
#     confirmação de cadastro e "esqueci a senha" ficavam mudos enquanto
#     Admin → E-mail dizia "Em uso" (medido em 2026-11-06);
#   - `docker service update --env-add`: todo "Update the stack" refaz o `auth`
#     a partir do arquivo da stack e o env some — e o setup só roda de novo se o
#     serviço DELE mudou. O e-mail morria em silêncio no redeploy seguinte.
#
# O que vale: o setup escreve GOTRUE_ENV num volume que o `auth` monta só para
# leitura, e o comando do `auth` (stack.yml) carrega o arquivo antes de subir.
# O volume sobrevive a redeploy; só muda quando o setup reescreve, e aí o setup
# reinicia o `auth` — só quando o conteúdo mudou.
#
# Fontes, na precedência do app e do kit (hostgator-setup-kit/_common.sh):
#   e-mail   → platform_smtp_settings (Admin → E-mail; host E remetente); senão
#              a Resend de platform_config, que também fala SMTP
#              (smtp.resend.com:465, usuário `resend`, senha = a chave); senão
#              nada muda — quem pôs SMTP direto no env do `auth` na stack manda.
#   cadastro → platform_settings.signup_mode: `so_convite` fecha o cadastro
#              direto (GOTRUE_DISABLE_SIGNUP=true); os outros e "sem linha", aberto.
# Consulta que FALHA não é "não tem": aquele grupo fica como estava, e o log diz.
#
# Stack antiga (colada antes deste arquivo, sem o volume no `auth`): cai no
# `--env-add` de antes, que vale até o próximo "Update the stack", e avisa.
GOTRUE_ENV="${GOTRUE_ENV:-/gotrue-env/gotrue.env}"
SEP=$'\x1f'

# Valor entre aspas simples, seguro para o `.` do sh do `auth`.
aspas_sh() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# Abre o envelope AES-256-GCM de platform_config (lib/crypto/aes_gcm.ts), com a
# AI_CRED_AES_KEY do app. Entrada: "cifra iv tag" em hex. Sai 1 se não abrir.
abrir_envelope() {
  [ -n "${AI_CRED_AES_KEY:-}" ] && command -v node >/dev/null 2>&1 || return 1
  node -e "const [c,i,t]=require('fs').readFileSync(0,'utf8').trim().split(' ').map(h=>Buffer.from(h,'hex'));const d=require('crypto').createDecipheriv('aes-256-gcm',Buffer.from(process.env.AI_CRED_AES_KEY,'base64'),i);d.setAuthTag(t);process.stdout.write(Buffer.concat([d.update(c),d.final()]).toString('utf8'))" 2>/dev/null
}

# A Resend da instalação, como valorDaInstalacao (lib/instalacao/config.ts):
# a linha manda, inclusive vazia; sem linha, o env. Envelope que não abre vale
# vazio. Imprime "chave<SEP>remetente"; sai 1 sem os dois, 2 se o banco falhou.
resend_da_instalacao() {
  local linhas chave eh valor ct iv tag api="${RESEND_API_KEY:-}" de="${RESEND_FROM_EMAIL:-}"
  linhas="$(psql "$URL" -tA -F "$SEP" -c "select chave, eh_segredo, coalesce(valor,''),
      coalesce(encode(ciphertext,'hex'),''), coalesce(encode(iv,'hex'),''), coalesce(encode(tag,'hex'),'')
    from public.platform_config where chave in ('RESEND_API_KEY','RESEND_FROM_EMAIL')" 2>/dev/null)" || return 2
  while IFS="$SEP" read -r chave eh valor ct iv tag; do
    [ -n "$chave" ] || continue
    if [ "$eh" = t ]; then
      valor="$(printf '%s %s %s' "$ct" "$iv" "$tag" | abrir_envelope)" || valor=""
    fi
    case "$chave" in
      RESEND_API_KEY) api="$valor" ;;
      RESEND_FROM_EMAIL) de="$valor" ;;
    esac
  done <<<"$linhas"
  api="$(printf '%s' "$api" | tr -d '[:space:]')"; de="$(printf '%s' "$de" | tr -d '[:space:]')"
  [ -n "$api" ] && [ -n "$de" ] || return 1
  printf '%s%s%s' "$api" "$SEP" "$de"
}

# Grupo e-mail, como pares "CHAVE<SEP>valor" por linha. Sai 1 sem fonte, 2 se
# não deu para ler (banco, ou valor com quebra de linha, que o env não carrega).
pares_do_email() {
  local linha="" host="" porta="" usuario="" senha="" remetente="" nome="" r="" rc=0
  linha="$(psql "$URL" -tA -F "$SEP" -c "select coalesce(smtp_host,''), smtp_port,
      coalesce(smtp_username,''),
      coalesce(case when smtp_password_encrypted is null then '' else public.fn_decrypt_oauth(smtp_password_encrypted) end,''),
      coalesce(from_email,''), coalesce(from_name,'')
    from public.platform_smtp_settings where id = 1" 2>/dev/null)" || return 2
  case "$linha" in *$'\n'*) return 2 ;; esac
  [ -z "$linha" ] || IFS="$SEP" read -r host porta usuario senha remetente nome <<<"$linha"
  if [ -z "$host" ] || [ -z "$remetente" ]; then
    r="$(resend_da_instalacao)" || { rc=$?; return "$rc"; }
    IFS="$SEP" read -r senha remetente <<<"$r"
    host=smtp.resend.com; porta=465; usuario=resend
  fi
  printf 'GOTRUE_SMTP_HOST%s%s\n' "$SEP" "$host"
  printf 'GOTRUE_SMTP_PORT%s%s\n' "$SEP" "${porta:-587}"
  printf 'GOTRUE_SMTP_USER%s%s\n' "$SEP" "$usuario"
  printf 'GOTRUE_SMTP_PASS%s%s\n' "$SEP" "$senha"
  printf 'GOTRUE_SMTP_ADMIN_EMAIL%s%s\n' "$SEP" "$remetente"
  # Nome em branco não vira env: a marca do produto não é deste arquivo.
  [ -z "$nome" ] || printf 'GOTRUE_SMTP_SENDER_NAME%s%s\n' "$SEP" "$nome"
}

# Grupo cadastro. Mesma régua do kit e de disableSignupEsperado
# (lib/auth/aviso-da-troca-de-modo.ts). Sai 2 se não deu para ler.
pares_do_cadastro() {
  local modo v
  modo="$(psql "$URL" -tA -c "select signup_mode from public.platform_settings where id = 1" 2>/dev/null)" || return 2
  modo="$(printf '%s' "$modo" | tr -d '[:space:]')"
  case "$modo" in
    so_convite) v=true ;;
    ""|aberto|com_aprovacao) v=false ;;
    *) return 2 ;;
  esac
  printf 'GOTRUE_DISABLE_SIGNUP%s%s\n' "$SEP" "$v"
}

# Pares → linhas `export CHAVE='valor'` do arquivo.
como_export() {
  local k v
  while IFS="$SEP" read -r k v; do
    [ -n "$k" ] && printf 'export %s=%s\n' "$k" "$(aspas_sh "$v")"
  done <<<"$1"
  return 0
}

gotrue_por_arquivo() {
  local img="$1" re="$2" email="$3" rc="$4" cad="$5" antigo="" novo="" tmp
  antigo="$(cat "$GOTRUE_ENV" 2>/dev/null || true)"
  novo="$(
    echo "# Escrito pelo setup da stack (deploy/portainer/imagens/setup.sh). Não edite:"
    echo "# o próximo setup reescreve a partir de Admin → E-mail e Admin → Cadastro."
    if [ "$re" = 0 ]; then como_export "$email"; else grep '^export GOTRUE_SMTP_' <<<"$antigo" || true; fi
    if [ "$rc" = 0 ]; then como_export "$cad"; else grep '^export GOTRUE_DISABLE_SIGNUP=' <<<"$antigo" || true; fi
  )"
  # Compara só o que o `auth` carrega: cabeçalho novo numa versão não reinicia.
  if [ "$(grep -v '^#' <<<"$novo" || true)" = "$(grep -v '^#' <<<"$antigo" || true)" ]; then
    echo "Serviço de login já estava em dia"
    return 0
  fi
  tmp="$GOTRUE_ENV.novo"
  printf '%s\n' "$novo" > "$tmp"
  # 0644: o `auth` roda sem root e precisa ler. O volume só existe para ele e
  # para o setup, como o env de qualquer serviço da stack.
  chmod 0644 "$tmp"
  mv -f "$tmp" "$GOTRUE_ENV"
  if docker service update --detach --force "$img" >/dev/null 2>&1; then
    echo "Serviço de login atualizado a partir de Admin → E-mail e Admin → Cadastro"
  else
    echo "AVISO: o arquivo do login foi escrito, mas $img não reiniciou; reinicie-o no Portainer."
  fi
  return 0
}

# Stack antiga: o `auth` não monta o volume. Vale até o próximo "Update the stack".
gotrue_por_env() {
  local img="$1" pares="$2" atual k v falta=0
  local args=()
  [ -n "$pares" ] || return 0
  atual="$(docker service inspect \
    --format '{{range .Spec.TaskTemplate.ContainerSpec.Env}}{{println .}}{{end}}' "$img" 2>/dev/null || true)"
  while IFS="$SEP" read -r k v; do
    [ -n "$k" ] || continue
    grep -Fqx -- "$k=$v" <<<"$atual" || falta=1
    args+=(--env-add "$k=$v")
  done <<<"$pares"
  if [ "$falta" = 0 ]; then
    echo "Serviço de login já estava em dia"
    return 0
  fi
  if docker service update --detach "${args[@]}" "$img" >/dev/null 2>&1; then
    echo "Serviço de login atualizado a partir de Admin → E-mail e Admin → Cadastro"
  else
    echo "AVISO: não deu para aplicar a configuração em $img; confira o serviço no Portainer."
  fi
  return 0
}

sincronizar_gotrue() {
  local img="${STACK}_auth" email="" cad="" re=0 rc=0 montagens="" env_atual="" pasta
  pasta="$(dirname "$GOTRUE_ENV")"
  email="$(pares_do_email)" || re=$?
  cad="$(pares_do_cadastro)" || rc=$?
  montagens="$(docker service inspect \
    --format '{{range .Spec.TaskTemplate.ContainerSpec.Mounts}}{{println .Target}}{{end}}' "$img" 2>/dev/null || true)"
  env_atual="$(docker service inspect \
    --format '{{range .Spec.TaskTemplate.ContainerSpec.Env}}{{println .}}{{end}}' "$img" 2>/dev/null || true)
$(cat "$GOTRUE_ENV" 2>/dev/null || true)"

  case "$re" in
    1) if grep -qE '^(export )?GOTRUE_SMTP_HOST=.+' <<<"$env_atual"; then
         echo "E-mail do login: Admin → E-mail e Resend vazios; fica o que o serviço já tem"
       else
         echo "AVISO: sem servidor de e-mail em Admin → E-mail nem Resend. O login continua sem mandar confirmação de cadastro nem 'esqueci a senha'."
       fi ;;
    2) echo "AVISO: não deu para ler o e-mail de Admin → E-mail no banco; o do login ficou como estava." ;;
  esac
  [ "$rc" = 0 ] || echo "AVISO: não deu para ler o modo de cadastro no banco; o cadastro direto ficou como estava."

  if grep -qxF -- "$pasta" <<<"$montagens" && [ -d "$pasta" ]; then
    gotrue_por_arquivo "$img" "$re" "$email" "$rc" "$cad"
  else
    echo "AVISO: a stack colada no Portainer é anterior ao arquivo do login. Gere a nova (gerar-stack.py) e cole em Stacks › deskcomm › Editor; até lá, o e-mail do login some a cada 'Update the stack'."
    [ "$re" = 0 ] || email=""
    [ "$rc" = 0 ] || cad=""
    gotrue_por_env "$img" "$(printf '%s\n%s' "$email" "$cad")"
  fi
  return 0
}
# <<< gotrue

criar_dono() {
  echo "Criando o dono ($OWNER_EMAIL)"
  local i
  for i in $(seq 1 60); do
    curl -fsS -o /dev/null http://supabase-gw:8000/auth/v1/health -H "apikey: $SERVICE_ROLE_KEY" && break
    [ "$i" = 60 ] && die "o Auth não ficou pronto"
    sleep 5
  done
  printf '{"email":"%s","password":"%s","email_confirm":true}' "$OWNER_EMAIL" "$OWNER_PASSWORD" | \
    curl -sS -o /dev/null -X POST http://supabase-gw:8000/auth/v1/admin/users \
      -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
      -H "Content-Type: application/json" --data-binary @- || true
  psql "$URL" -v ON_ERROR_STOP=1 -q -v email="$OWNER_EMAIL" <<'SQL'
select set_config('deskcomm.owner', :'email', false);
do $$
declare v_org uuid; v_uid uuid; v_email text := current_setting('deskcomm.owner');
begin
  select id into v_uid from auth.users where email = v_email;
  if v_uid is null then
    raise exception 'usuário % não encontrado: a criação no Auth falhou', v_email;
  end if;
  select id into v_org from public.organizations where slug = 'minha-empresa';
  if v_org is null then
    insert into public.organizations (slug, display_name, legal_name, locale, created_by)
    values ('minha-empresa', 'Minha Empresa', 'Minha Empresa', 'pt-BR', v_uid)
    returning id into v_org;
  end if;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
  values (v_uid, v_org, 'admin', now())
  on conflict (user_id, organization_id) do update set role = 'admin', revoked_at = null;
  if not exists (select 1 from public.platform_admins where user_id = v_uid and revoked_at is null) then
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
    values (v_uid, v_uid, 'full', false, 'Bootstrap inicial do self-host');
  end if;
end $$;
SQL
}

# O setup antigo instala o observador ao receber a imagem nova. Assim quem já
# colou a stack não precisa editar chaves ou acrescentar serviço manualmente.
#
# O serviço criado aqui leva o rótulo de stack do Docker. Sem ele, o próximo
# "Update the stack" de uma stack que já declara o `runtime` tenta CRIAR o
# serviço e falha com "name conflicts with an existing object" (15/12 e
# 22/12/2026, em produção): o `docker stack deploy` só atualiza o que encontra
# pelo rótulo `com.docker.stack.namespace`. Com o rótulo, ele adota este
# serviço e o substitui pela definição da stack.
instalar_observador() {
  local servico="${STACK}_runtime" imagem="ghcr.io/${IMAGE_OWNER}/deskcomm-setup:${DESKCOMM_VERSION}"
  if docker service inspect "$servico" >/dev/null 2>&1; then
    swarm_com_retry update --detach --image "$imagem" --args=--runtime "$servico" >/dev/null || return 1
  else
    swarm_com_retry create --detach --name "$servico" \
      --label "br.portainer.runtime.stack=$STACK" \
      --label "com.docker.stack.namespace=$STACK" \
      --container-label "com.docker.stack.namespace=$STACK" \
      --constraint 'node.role==manager' --network "${STACK}_interno" \
      --mount 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock,readonly' \
      --mount "type=volume,src=${STACK}_setup-estado,dst=/estado" \
      --env "STACK=$STACK" --env "IMAGE_OWNER=$IMAGE_OWNER" \
      --limit-memory 512M --restart-condition any \
      --health-cmd 'test -n "$(find /tmp -maxdepth 1 -name runtime-ok -mmin -10 -print)"' \
      --health-interval 60s --health-start-period 300s \
      "$imagem" --runtime >/dev/null || return 1
  fi
  # A primeira observação pode esperar o app ficar saudável e conferir a origem.
  aguardar_replicas "$servico" 1 180
}

# A carência do worker vem da stack colada no Portainer, e quem colou antes de
# 22/12/2026 tem 30 s: o worker leva ~2 min compilando e, no Swarm, morre em
# laço antes de ficar pronto (e a retomada abaixo desiste dele). O setup sobe a
# carência sozinho, para a correção chegar sem ninguém editar a stack. Só mexe
# quando está abaixo do mínimo: a stack que já pede mais não é tocada, e o
# próximo Update de uma stack antiga volta a ser corrigido no deploy seguinte.
CARENCIA_MINIMA_DO_WORKER=300

garantir_carencia_do_worker() {
  local s="${STACK}_worker" atual
  atual="$(docker service inspect \
    --format '{{with .Spec.TaskTemplate.ContainerSpec.Healthcheck}}{{printf "%d" .StartPeriod}}{{end}}' \
    "$s" 2>/dev/null)" || return 0
  case "$atual" in ''|*[!0-9]*) return 0 ;; esac
  [ "$atual" -lt $((CARENCIA_MINIMA_DO_WORKER * 1000000000)) ] || return 0
  echo "Worker com carência curta na stack; subindo para ${CARENCIA_MINIMA_DO_WORKER}s"
  swarm_com_retry update --detach --health-start-period "${CARENCIA_MINIMA_DO_WORKER}s" "$s" >/dev/null \
    || echo "AVISO: não deu para ajustar a carência de $s; troque o start_period do worker para ${CARENCIA_MINIMA_DO_WORKER}s no editor da stack."
  return 0
}

atualizar_servicos() {
  local par s replicas
  echo "Atualizando os serviços para $DESKCOMM_VERSION"
  for par in app:deskcommcrm worker:deskcomm-worker scheduler:deskcomm-scheduler; do
    s="${STACK}_${par%%:*}"
    docker service inspect "$s" >/dev/null 2>&1 || die "serviço obrigatório ausente: $s"
    swarm_com_retry update --detach --image "ghcr.io/${IMAGE_OWNER}/${par##*:}:${DESKCOMM_VERSION}" "$s" >/dev/null || die "a atualização de $s falhou"
    replicas="$(docker service inspect --format '{{.Spec.Mode.Replicated.Replicas}}' "$s")"
    aguardar_replicas "$s" "$replicas" "$ESPERA_DE_SUBIDA" || die "a atualização de $s não ficou pronta"
  done
  instalar_observador || die "não foi possível iniciar a confirmação da versão"
  echo "Pronto."
}

main() {
  : "${STACK:?}" "${IMAGE_OWNER:?}" "${DESKCOMM_VERSION:?}" "${POSTGRES_PASSWORD:?}"
  : "${SERVICE_ROLE_KEY:?}" "${OWNER_EMAIL:?}" "${OWNER_PASSWORD:?}"
  : "${NUVEMSHOP_OAUTH_ENCRYPTION_KEY:?}" "${CPF_ENCRYPTION_KEY:?}"
  URL="postgresql://postgres:${POSTGRES_PASSWORD}@supabase-db:5432/postgres"
  BASELINE=/schema/baseline.sql
  MARCA=/estado/baseline.sha256
  # Os mesmos filtros de hostgator-setup-kit/_common.sh (reaplicar_baseline).
  ERROS_BENIGNOS='already exists|multiple primary keys|multiple default values|is already a member|already a partition'
  ERROS_DE_DISPUTA='deadlock detected|could not serialize access|lock timeout|could not obtain lock|terminating connection|server closed the connection|connection to server was lost|SSL connection has been closed unexpectedly|SSL SYSCALL error|remaining connection slots|too many clients|max client(s| connections) reached|the database system is (starting up|shutting down|in recovery mode|not yet accepting connections)|Temporary failure in name resolution|Connection refused|Connection timed out|timeout expired|Network (is )?unreachable'
  # Quem fala com o banco: com eles de pé, a troca das regras de isolamento trava.
  QUEM_PAUSA="${STACK}_app ${STACK}_worker ${STACK}_scheduler ${STACK}_rest ${STACK}_realtime"
  PAUSADOS=""

  trap finalizar EXIT
  trap 'exit 130' INT TERM

  garantir_carencia_do_worker

  echo "Esperando o banco e o Storage"
  for i in $(seq 1 120); do
    n="$(sql "select count(*) from information_schema.tables where table_schema='storage' and table_name in ('buckets','objects')" 2>/dev/null || true)"
    [ "$n" = "2" ] && break
    [ "$i" = 120 ] && die "o banco ou o Storage não ficaram prontos"
    sleep 5
  done

  atual="$(sha256sum "$BASELINE" | cut -d' ' -f1)"
  existe="$(sql "select 1 from information_schema.tables where table_schema='public' and table_name='organizations'")"
  psql "$URL" -v ON_ERROR_STOP=1 -q -c \
    "create extension if not exists vector with schema public; create extension if not exists citext with schema public; create extension if not exists pg_trgm with schema public;" >/dev/null

  if [ "$existe" != "1" ]; then
    echo "Banco novo: aplicando o schema"
    psql "$URL" -v ON_ERROR_STOP=1 -q -f "$BASELINE" >/dev/null || die "o schema falhou"
  elif [ "${FORCAR_SCHEMA:-}" = "1" ] || [ "$(cat "$MARCA" 2>/dev/null || true)" != "$atual" ]; then
    echo "Schema mudou: pausando o CRM durante a aplicação"
    pausar || die "não foi possível pausar os serviços antes do schema"
    reaplicar || die "o schema não fechou; confira os logs antes de tentar novamente"
  else
    echo "Schema sem mudança"
  fi
  printf '%s\n' "$atual" > "$MARCA"
  semear_chaves
  sincronizar_gotrue
  psql "$URL" -q -c "notify pgrst, 'reload schema'" >/dev/null

  [ "$(sql "select count(*) from public.platform_admins where revoked_at is null")" != "0" ] || criar_dono
  retomar || die "a retomada dos serviços falhou"

  atualizar_servicos
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [ "${1:-}" = --runtime ]; then exec python3 /runtime.py; fi
  main "$@"
fi
