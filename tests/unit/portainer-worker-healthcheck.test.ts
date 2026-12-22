import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O worker roda TypeScript pelo tsx e compila tudo a cada partida. Medido em
// 22/12/2026 numa VPS de 4 vCPU: o contêiner subiu às 15:33:36 e a porta 8787
// só abriu às 15:35:30. No Swarm, contêiner "unhealthy" é morto e substituído;
// com 30 s de carência o worker morria logo antes de ficar pronto, em laço, e a
// IA parou de responder até a carência ser aumentada à mão.

function segundos(valor: string): number {
  const partes = [...valor.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  expect(partes.length, `duração ilegível: ${valor}`).toBeGreaterThan(0);
  const unidade = { ms: 0.001, s: 1, m: 60, h: 3600 } as const;
  return partes.reduce(
    (total, [, n, u]) => total + Number(n) * unidade[u as keyof typeof unidade],
    0,
  );
}

function blocoDoServico(stack: string, nome: string): string {
  const inicio = stack.indexOf(`\n  ${nome}:\n`);
  expect(inicio, `serviço ${nome} ausente`).toBeGreaterThan(-1);
  const resto = stack.slice(inicio + 1);
  const fim = resto.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return fim === -1 ? resto : resto.slice(0, fim + 1);
}

function campo(bloco: string, nome: string): string | undefined {
  return bloco.match(new RegExp(`\\n {6}${nome}: ([^\\n]+)`))?.[1]?.trim();
}

const stack = readFileSync("deploy/portainer/stack.yml", "utf8");
const setup = readFileSync("deploy/portainer/imagens/setup.sh", "utf8");

describe("healthcheck do worker na stack do Portainer", () => {
  const worker = blocoDoServico(stack, "worker");

  it("continua testando a porta de saúde do próprio worker", () => {
    expect(worker).toContain("http://127.0.0.1:8787/healthz");
  });

  it("dá ao worker tempo de compilar antes do primeiro julgamento", () => {
    const carencia = campo(worker, "start_period");
    expect(carencia, "healthcheck do worker sem start_period").toBeDefined();
    expect(segundos(carencia ?? "0s")).toBeGreaterThanOrEqual(300);
  });
});

describe("espera do setup cobre a carência dos serviços que ele religa", () => {
  const rodadas = Number(setup.match(/^ESPERA_DE_SUBIDA=(\d+)$/m)?.[1]);

  it("declara a espera num lugar só", () => {
    expect(Number.isInteger(rodadas), "ESPERA_DE_SUBIDA ausente em setup.sh").toBe(true);
  });

  it("a retomada e a troca de imagem usam essa espera", () => {
    expect(setup).toMatch(/aguardar_replicas "\$s" "\$replicas" "\$ESPERA_DE_SUBIDA"(?: \|\| die)/);
    expect(setup).toMatch(/aguardar_replicas "\$s" "\$replicas" "\$ESPERA_DE_SUBIDA"; then/);
  });

  it("garante a carência do worker antes de pausar e religar os serviços", () => {
    const principal = setup.slice(setup.indexOf("\nmain() {"));
    const garantia = principal.indexOf("\n  garantir_carencia_do_worker\n");
    expect(garantia, "main() não chama garantir_carencia_do_worker").toBeGreaterThan(-1);
    expect(garantia).toBeLessThan(principal.indexOf("pausar ||"));
    expect(garantia).toBeLessThan(principal.indexOf("retomar ||"));
  });

  it("o mínimo que o setup garante é o mesmo que o molde pede", () => {
    const minimo = Number(setup.match(/^CARENCIA_MINIMA_DO_WORKER=(\d+)$/m)?.[1]);
    const molde = segundos(campo(blocoDoServico(stack, "worker"), "start_period") ?? "0s");
    expect(minimo).toBe(molde);
  });

  // Quem o setup pausa e religa (QUEM_PAUSA) e quem ele troca de imagem.
  for (const nome of ["app", "worker", "scheduler", "rest", "realtime"]) {
    it(`não desiste de ${nome} dentro da carência`, () => {
      const bloco = blocoDoServico(stack, nome);
      const carencia = segundos(campo(bloco, "start_period") ?? "0s");
      const intervalo = segundos(campo(bloco, "interval") ?? "0s");
      // aguardar_replicas dorme 5 s por rodada.
      expect(rodadas * 5).toBeGreaterThanOrEqual(carencia + intervalo);
    });
  }
});
