---
impacto: exige_acao
secao: corrigido
titulo: O Swarm não derruba mais o banco por uma lentidão passageira
---

O healthcheck do banco na stack do Portainer tolera até 3 minutos sem resposta e dá
5 minutos para o Postgres se recuperar depois de uma queda. Antes, 50 segundos de
lentidão, comum num redeploy com a máquina cheia, bastavam para o Swarm matar o banco
e deixar o CRM fora do ar.

## Requer atenção

Quem instalou pela stack do Portainer gera a stack de novo com `gerar-stack.py` e cola
em **Stacks › deskcomm › Editor**. Rode o gerador **sem** `--nova-instalacao`, com o
`chaves.env` original em `deploy/portainer/privado/`: sem ele, o gerador agora recusa em
vez de criar chaves novas. A troca reinicia o banco uma vez: faça num horário de pouco
uso. Quem instalou pelo kit de VPS não precisa fazer nada.
