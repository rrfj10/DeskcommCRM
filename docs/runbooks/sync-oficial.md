# PR automático com melhorias oficiais para a 3f-custom

A cada seis horas, o workflow `sync-oficial.yml` consulta a `main` oficial e prepara
um PR para `3f-custom`. Você aprova e faz o merge. Não há merge automático nem
reset de branch. As mudanças oficiais são combinadas com a branch personalizada
antes dos checks quando não há conflito; com conflito, o PR fica em rascunho e
exige resolução manual. Testes verdes sobre uma branch ainda não integrada não
provam a combinação com as personalizações.

## Ativar uma vez

1. Mescle o PR da automação na **branch padrão do repositório**, hoje `main`.
   O agendamento do GitHub só executa arquivos presentes na branch padrão.
   Esse PR instala só a automação; não sincroniza o código antigo da main do fork.
2. No GitHub, em **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens**, crie um token dedicado com acesso apenas a
   `rrfj10/DeskcommCRM`. Permissões de repositório: **Contents**, **Pull requests**
   e **Workflows**, todas em **Read and write**. Workflows é necessário porque
   sincronizar a main também pode trazer arquivos de `.github/workflows/`.
   Defina uma validade e renove o segredo antes de expirar.
3. Em **rrfj10/DeskcommCRM → Settings → Secrets and variables → Actions →
   Secrets → New repository secret**, cadastre-o como `UPSTREAM_SYNC_TOKEN`.
   Cole o token apenas no campo de segredo do GitHub; não em conversa ou arquivo.
4. Na aba **Variables**, crie `SYNC_OFICIAL_LIGADO` com valor `1`.
5. Em **Actions → Sincronizar projeto oficial → Run workflow**, selecione a
   branch padrão e execute uma primeira rodada. Ela permite testar antes de
   ligar o agendamento, pois a execução manual não exige a variável ligada.

Usamos um token dedicado para que a criação/atualização do PR dispare os checks
sem uma segunda aprovação para executar workflows. O token automático
`GITHUB_TOKEN` tem restrições de encadeamento de execuções:
[documentação do GitHub](https://docs.github.com/en/actions/concepts/security/github_token).

O workflow usa `permissions: contents: read` para o token automático. Só o passo
que autentica o Git e o sincronizador recebem o token dedicado. Nenhum token vai
em URL ou argumento de comando.

## No dia a dia

- Sem novidades, a execução encerra sem criar PR.
- Com novidades, abre um rascunho `chore(sync): melhorias oficiais para 3f-custom`.
- Mantém no máximo um PR automático aberto. Novas rodadas atualizam esse PR sem
  reescrever o histórico da branch. Uma atualização volta o PR ao estado de
  rascunho para que a aprovação seja sobre os commits atuais.
- Com conflito, resolve-se o PR manualmente. O GitHub mostra o conflito; o corpo
  do PR e o log da execução registram a integração incompleta. O robô nunca escolhe
  um lado nem descarta commits. Se uma etapa de Git/API falhar por outro motivo,
  o job fica vermelho, sem anunciar sincronização concluída.
- Depois da resolução, confira `verify`, `build-and-size`, `invariants`, `e2e` e
  `imagens-ok` sobre a integração atual. Marque o PR como pronto e faça o merge
  quando aprovar. O merge pode acionar a publicação e o Portainer já configurados.
- O robô não configura `PORTAINER_WEBHOOK_SETUP` nem atualiza imagens do WAHA.

## Desligar e diagnosticar

Mude `SYNC_OFICIAL_LIGADO` para `0`. PRs e commits existentes são preservados.
O botão manual continua disponível. Se trocar a branch padrão, leve o workflow,
o script e seus testes para ela; o agendamento deixa de funcionar se eles não
estiverem presentes. O GitHub pode atrasar agendamentos e desativá-los após
inatividade em repositórios públicos; confira a última execução em Actions.

Para medir a configuração sem ler credenciais:

```sh
gh repo view rrfj10/DeskcommCRM --json defaultBranchRef
gh secret list --repo rrfj10/DeskcommCRM
gh variable get SYNC_OFICIAL_LIGADO --repo rrfj10/DeskcommCRM
gh run list --repo rrfj10/DeskcommCRM --workflow sync-oficial.yml --limit 5
python3 -m unittest discover -s tests/automation -p 'test_sync_oficial.py' -v
```

Os testes usam repositórios Git descartáveis e simulam apenas a API de PRs:
sem novidades, integração limpa, conflitos, atualização sem reescrita e
idempotência. Não usam token nem a rede.
