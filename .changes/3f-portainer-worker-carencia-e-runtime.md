---
impacto: nada_mudou
secao: corrigido
titulo: Portainer não derruba mais o worker na partida nem trava o Update no observador
---

Na stack do Portainer, o worker passa a ter 5 minutos de carência antes do primeiro teste de saúde. Ele leva cerca de 2 minutos para compilar a cada partida e, no Swarm, um contêiner reprovado é morto: com os 30 segundos de antes, o worker morria logo antes de ficar pronto, em laço, e a IA parava de responder. O setup também passa a esperar esse tempo ao religar os serviços, em vez de desistir no meio da carência.

O observador (`deskcomm_runtime`) criado pelo setup passa a ser reconhecido como parte da stack, e o **Update the stack** deixa de falhar com "name conflicts with an existing object".

Quem colou a stack antes desta versão não precisa editar nada: a cada deploy o setup confere a carência do worker e, se estiver abaixo de 5 minutos, ajusta o serviço sozinho.
