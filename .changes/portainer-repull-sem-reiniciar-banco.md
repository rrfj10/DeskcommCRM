---
impacto: nada_mudou
secao: corrigido
titulo: Re-pull no Portainer não reinicia mais o banco
---

As imagens do banco e do gateway deixam de mudar de digest a cada versão sem mudar de
conteúdo. Um Re-pull da stack atualiza o CRM sem derrubar o Postgres, o gateway e,
com eles, o Realtime.
