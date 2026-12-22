# Instalar pelo Portainer (Docker Swarm)

Uma stack só, colada no Portainer. Nada roda por SSH e nenhum arquivo fica na VPS.
Voz e telefonia (wacalls, asterisk, voice-agent) não entram.

## Antes de começar

- Portainer com Swarm ativo e Traefik lendo serviços Swarm.
- O domínio apontando para a VPS, sem proxy da Cloudflare (nuvem cinza).
- Imagens publicadas e públicas: o workflow `imagens-3f-custom.yml` publica seis
  pacotes no GHCR do fork. Na primeira vez, confira a visibilidade em cada um em
  **Package settings › Change visibility**. Tornar público não tem volta.

## Instalar

No seu computador, na raiz do repositório:

```bash
python3 deploy/portainer/gerar-stack.py --nova-instalacao --domain SEU_DOMINIO --owner SEU_EMAIL \
  --traefik-network REDE_DO_TRAEFIK --certresolver SEU_CERTRESOLVER
pbcopy < deploy/portainer/privado/stack.yml
```

No Portainer: **Stacks › Add stack**, nome `deskcomm` (exatamente esse), cole no
**Web editor** e clique em **Deploy the stack**.

O serviço `deskcomm_setup` aplica o schema e cria o dono, e termina como `Complete`.
Leva alguns minutos. A senha do primeiro acesso é a linha `OWNER_PASSWORD` de
`deploy/portainer/privado/chaves.env`.

**Guarde `chaves.env` fora do computador.** Sem esse arquivo, os dados cifrados do
banco não voltam num restauro. A stack colada tem as mesmas chaves: não a compartilhe.

## E-mail e cadastro do login

O produto tem **dois caminhos de e-mail**, configurados em lugares diferentes:

| E-mail | Quem manda | Onde se configura |
| --- | --- | --- |
| Convite da equipe, export de LGPD, alarme de SLA | o CRM | **Admin › E-mail** (grava no banco) |
| Confirmação de cadastro e "esqueci a senha" | o serviço de login (`auth`) | o mesmo **Admin › E-mail**, levado pelo `setup` |

O serviço de login não tem API de configuração, então o `setup` escreve um arquivo
no volume `deskcomm_gotrue-env`, e o `auth` o carrega ao subir (função
`sincronizar_gotrue`, em `imagens/setup.sh`). O arquivo leva:

- **o SMTP de Admin › E-mail**, com a senha decifrada no banco; se a tela não tem
  servidor SMTP mas tem a **Resend**, ela vai como SMTP (`smtp.resend.com:465`);
- **o modo de cadastro de Admin › Cadastro**: em "só convite", o cadastro direto
  no serviço de login fica fechado.

Consequências práticas:

- **Depois de trocar Admin › E-mail ou o modo de cadastro**, o login só passa a
  usá-los na próxima execução do `setup`: dispare o webhook (veja *Atualização
  automática*) ou, em **Services › deskcomm_setup**, clique em **Update the service**
  com *Force update*. A tela de cadastro avisa quando o login ainda está no modo antigo.
- ***Update the stack* não apaga nada:** o arquivo mora num volume, e o `auth`
  recriado o carrega de novo. (A prova roda no CI: `prova.sh` recria o `auth` por
  redeploy e confere o SMTP no processo.)
- Quem pôs `GOTRUE_SMTP_*` **direto no env do `auth`**, na stack, continua valendo
  enquanto Admin › E-mail e a Resend estiverem vazios. Com SMTP na tela, a tela manda.
- Consulta ao banco que falha não apaga nada: o `setup` mantém o que estava e o log
  traz um `AVISO`. Sem e-mail em lugar nenhum, o `AVISO` diz que o login está mudo.
- O volume é local ao nó: a stack assume um Swarm de um nó só (uma VPS).

**Instalação feita antes deste arquivo existir:** gere a stack de novo
(`gerar-stack.py`, que reaproveita as chaves) e cole em **Stacks › deskcomm ›
Editor › Update the stack**. Até lá o `setup` segue pelo caminho antigo — que vale
até o próximo *Update the stack* — e o log pede a troca.

## Proxy de saída do WhatsApp

A stack preserva estas referências mesmo depois de executar `gerar-stack.py`.
Em **Stacks › sua stack › Editor › Environment variables**, configure:

| Variável | Valor |
| --- | --- |
| `WAHA_PROXY_SERVER` | Endereço e porta, por exemplo `p.webshare.io:80`, sem `http://` |
| `WAHA_PROXY_USERNAME` | Usuário do proxy |
| `WAHA_PROXY_PASSWORD` | Senha do proxy |

Clique em **Update the stack**. Sem essas variáveis, a saída continua direta.
O proxy é global para as sessões sem configuração própria. A opção rotativa do
fornecedor não garante estabilidade nem impede restrições da conta.
As credenciais ficam fora do texto YAML, mas continuam acessíveis aos
administradores do Portainer/Docker nas variáveis do serviço; isto não é Docker Secret.
Guarde os valores no Portainer: o gerador não os lê nem os grava em `chaves.env`.

## Atualização automática

Uma vez só:

1. No Portainer, abra **Services › deskcomm_setup**, ligue **Service webhook** e
   copie a URL. Quem tem a URL dispara o serviço: não a publique.
2. Grave no GitHub: `gh secret set PORTAINER_WEBHOOK_SETUP --repo rrfj10/DeskcommCRM`.

A partir daí, cada merge na `3f-custom` publica imagens com tag por SHA, prova essa
versão num Swarm descartável, promove as imagens aprovadas para `3f-custom` e chama
o `setup`. Se a prova falhar, a tag móvel permanece na versão anterior. A promoção
das seis tags é sequencial: não é uma transação entre pacotes.

O setup aplica o schema quando necessário, preserva a quantidade anterior de
réplicas ao retomar e aguarda a convergência dos serviços. Conflitos transitórios
`update out of sequence` têm até cinco tentativas; rollback, pausa ou timeout
interrompem a execução sem imprimir “Pronto.”.

Com schema novo, o CRM fica fora do ar durante a aplicação. Uma falha não desfaz
SQL já aplicado nem garante retorno à imagem anterior: o Portainer também pode
ter atualizado serviços. Confira as tarefas e os logs em **Services › deskcomm_setup**.
O rollback configurado no serviço app é diferente de rollback de banco.

## Processos do observador

A imagem `deskcomm-setup` inclui o Tini como processo inicial para encaminhar sinais
e recolher descendentes órfãos do observador. A origem também foi fechada: o observador roda o Git sem manutenção destacada (cada `git fetch` disparava uma) e, quando um comando estoura o prazo, encerra o grupo inteiro de processos, não só o filho direto. A proteção acompanha a imagem, inclusive
quando o serviço é recriado pelo setup ou pelo editor de stacks; é preciso atualizar
a imagem e recriar a tarefa para recebê-la. `--init` no serviço pode coexistir com
o Tini da imagem: ele é registrado como subreaper (`-s`) e recolhe os órfãos mesmo sem ser o PID 1. Monitore os PIDs após a atualização: a recriação, por si só, não
comprova que um acúmulo recorrente foi resolvido.

## Re-pull sem reiniciar o banco

O Swarm recria um serviço quando o digest da imagem muda. As imagens `deskcomm-db` e
`deskcomm-gw` são o upstream fixado mais arquivos com checksum, e saem do CI sem rótulo
de commit e sem atestado: o digest só muda quando o conteúdo muda. Assim um Re-pull
atualiza app, worker, scheduler e observador sem derrubar o Postgres nem o gateway. O
job **publicar** avisa, para essas duas imagens, se o merge vai recriar o serviço.
O CI reconstrói cada imagem sem cache e só promove a versão se os digests coincidirem.
O deploy automático atualiza app, worker, scheduler e observador; alterações no banco
ou gateway entram na instalação quando o operador faz Re-pull da stack.

## Healthcheck do banco

O banco roda numa réplica só. Quando o healthcheck reprova, o Swarm mata o contêiner
e sobe outro, e o CRM fica sem banco até ele voltar. Por isso a stack tolera até
3 minutos de `pg_isready` sem resposta e dá 5 minutos de carência na subida, tempo para
o Postgres recuperar o log de transações depois de uma queda. A mudança só chega à
VPS quando a stack é gerada de novo (`gerar-stack.py`) e colada em
**Stacks › deskcomm › Editor**.

## Gerar a stack de novo sem trocar as chaves

O gerador reaproveita `deploy/portainer/privado/chaves.env`. Para atualizar uma
instalação, rode-o **sem** `--nova-instalacao`: se o arquivo não estiver lá, ele recusa
em vez de criar chaves novas, que deixariam o banco, os logins e os dados cifrados
inacessíveis. Restaure o `chaves.env` original antes de gerar. `--nova-instalacao`
serve só para a primeira instalação.

## Versão confirmada no rodapé

O serviço `deskcomm_runtime` observa app, worker e scheduler a cada cinco minutos
e envia um heartbeat autenticado pela rede interna. Usa os IDs reais dos
containers/imagens, os healthchecks, a revisão OCI e uma release oficial
comprovadamente ancestral do código do fork. A versão base aparece com a marca
“Personalizada” quando a revisão do fork difere da release.

O build resolve essa base pelas tags oficiais e pelo histórico Git, não pelo
`package.json` (que mantém uma versão de desenvolvimento) nem pela tag móvel
`3f-custom`. Se o build não comprovar uma release ancestral, a publicação falha.
A prova da stack no CI exige uma observação completa gravada antes de promover
as imagens para produção. PRs deste fork podem publicar/provar imagens por SHA;
essas candidatas não movem a tag de produção nem chamam o webhook.

Quem já colou a stack antiga recebe o observador pelo setup atualizado, sem
copiar novamente chaves. Nesse caso o serviço aparece em **Services** como
`deskcomm_runtime`, gerenciado pelo setup; a stack nova também o declara no molde.
O serviço criado pelo setup leva o rótulo de stack do Docker
(`com.docker.stack.namespace`). Sem ele, numa stack que já declara o `runtime`, o
próximo **Update the stack** tentava criar o serviço de novo e falhava com
`name conflicts with an existing object` (aconteceu em produção em 15/12 e 22/12/2026);
com ele, o Portainer adota o serviço e o substitui pela definição do molde. O custo
fica com a stack antiga, que não declara o `runtime`: se o prune do editor estiver
ligado, ele remove o serviço, e o setup o recria no mesmo deploy. O socket do Docker fica no setup/observador, nunca no
app. Como o setup, o observador tem autoridade do daemon; o mount `ro` não é uma
restrição de operações da API do Docker. As credenciais de heartbeat são lidas
da configuração do serviço app e não são copiadas para logs ou para o payload.

Sem três serviços saudáveis, com revisões divergentes ou sem comprovação da
origem, o aviso continua. Após quinze minutos sem observação válida, a confirmação
vence. O processo reporta falhas nos logs de `deskcomm_runtime`; se não conseguir
entregar os heartbeats, seu healthcheck também falha. Esta integração observa;
não executa pedidos de atualização vindos do CRM nem anuncia versão nova do fork.
A coleta é local ao manager, para a VPS de nó único deste kit. Um Swarm com
containers distribuídos entre vários nós exige coleta remota autenticada e não
é certificado por este observador.

## Diagnosticar erro na atualização

O setup é uma tarefa finita: `0/1` após `Complete` com código 0 é esperado. Não
altere réplicas para mantê-lo em execução. O resultado da stack não se deduz apenas
do número de réplicas ou de logs de várias execuções misturados.

No Portainer, expanda as tarefas do serviço e confira a execução mais recente,
seu código de saída e o campo Error. Confira também app, worker e scheduler. Uma
tarefa antiga Failed pode continuar no histórico mesmo com uma substituta Running.
Os logs da aplicação são diferentes dos logs da tarefa de setup.

Há um [bug reportado no Portainer 2.45](https://github.com/portainer/portainer/issues/13281)
no qual uma tarefa histórica marca a atualização da stack como erro e o editor pode
voltar ao arquivo anterior embora o Swarm tenha aplicado a atualização. A versão
2.45.3 LTS observada no incidente requer essa checagem. O rótulo de uma release na
issue não prova que a correção já foi publicada: confira as notas oficiais antes
de planejar atualização do Portainer.

Se a mensagem for `update out of sequence`, não dispare outra atualização enquanto
setup ou serviços estiverem mudando. A repetição limitada do setup não serializa
uma operação externa do Portainer. Antes de repetir, compare a imagem/digest e as
configurações efetivas com o editor salvo. Não remova a stack nem os volumes para
limpar um alerta. Um “Pronto.” do setup não substitui testar o acesso ao CRM.

## Voltar uma versão

Em **Stacks › deskcomm › Editor**, troque a tag `3f-custom` por `sha-abc1234` nas
imagens e em `DESKCOMM_VERSION`, e clique em **Update the stack**. Schema não volta
junto: se a versão nova mudou o banco, restaure o backup.

## Desfazer

Remova a stack `deskcomm` no Portainer. Os volumes `deskcomm_*` guardam os dados
até serem apagados em **Volumes**, o que destrói banco e anexos.

## Ainda não coberto

Backup automático. Até existir, nada copia o banco para fora da VPS.
