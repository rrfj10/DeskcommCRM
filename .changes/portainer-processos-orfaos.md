---
impacto: nada_mudou
secao: corrigido
titulo: O observador no Portainer recolhe processos órfãos
---

A imagem do setup inclui um processo inicial que recolhe processos órfãos do
observador, e o observador deixa de criá-los: o Git não destaca mais a manutenção
automática e um comando que estoura o prazo leva junto os processos que abriu.
