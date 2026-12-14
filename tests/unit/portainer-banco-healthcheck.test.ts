import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O banco é uma réplica só. Quando o healthcheck reprova, o Swarm mata o
// contêiner e sobe outro: com o Postgres, isso derruba o CRM inteiro e, depois
// de uma morte abrupta, interrompe a recuperação do log de transações, que
// recomeça do zero na tarefa seguinte. Medido em 14/12/2026 na VPS: o banco
// sumiu da rede (`supabase-db` sem resolver) por minutos num redeploy em que a
// imagem não mudou.

function segundos(valor: string): number {
  const partes = [...valor.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  expect(partes.length, `duração ilegível: ${valor}`).toBeGreaterThan(0);
  const unidade = { ms: 0.001, s: 1, m: 60, h: 3600 } as const;
  return partes.reduce((total, [, n, u]) => total + Number(n) * unidade[u as keyof typeof unidade], 0);
}

function blocoDoServico(stack: string, nome: string): string {
  const inicio = stack.indexOf(`\n  ${nome}:\n`);
  expect(inicio, `serviço ${nome} ausente`).toBeGreaterThan(-1);
  const resto = stack.slice(inicio + 1);
  const fim = resto.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return fim === -1 ? resto : resto.slice(0, fim + 1);
}

function campo(bloco: string, nome: string): string {
  const achado = bloco.match(new RegExp(`\\n {6}${nome}: ([^\\n]+)`));
  const valor = achado?.[1];
  expect(valor, `healthcheck sem ${nome}`).toBeDefined();
  return (valor ?? "").trim();
}

describe("healthcheck do banco na stack do Portainer", () => {
  const stack = readFileSync("deploy/portainer/stack.yml", "utf8");
  const banco = blocoDoServico(stack, "db");

  it("continua existindo e testando o próprio Postgres", () => {
    expect(banco).toContain('test: ["CMD", "pg_isready", "-U", "postgres", "-h", "localhost"]');
  });

  it("dá tempo para a recuperação depois de uma morte abrupta", () => {
    expect(segundos(campo(banco, "start_period"))).toBeGreaterThanOrEqual(300);
  });

  it("não mata o banco por uma lentidão de poucos minutos", () => {
    const intervalo = segundos(campo(banco, "interval"));
    const tentativas = Number(campo(banco, "retries"));
    expect(segundos(campo(banco, "timeout"))).toBeGreaterThanOrEqual(10);
    expect(intervalo * tentativas).toBeGreaterThanOrEqual(180);
  });
});
