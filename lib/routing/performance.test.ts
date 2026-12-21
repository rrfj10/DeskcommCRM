import { describe, expect, it } from "vitest";
import { esperaPelaRetomada, intervaloDaRetomada, marcaDeRetomada } from "./retomada-da-ia";
import { intercalarFila } from "./worker";

const agora = new Date("2026-12-21T12:00:00Z");
const horasAtras = (h: number) => new Date(agora.getTime() - h * 3_600_000).toISOString();

describe("espera progressiva da retomada", () => {
  it.each([
    [0, 5],
    [1, 5],
    [1.01, 15],
    [6, 15],
    [6.01, 30],
    [24, 30],
    [24.01, 60],
    [72, 60],
    [72.01, 180],
    [168, 180],
    [168.01, 360],
  ])("%s horas de inatividade: %s minutos", (horas, minutos) => {
    expect(intervaloDaRetomada(agora, [horasAtras(horas)])).toBe(minutos * 60_000);
  });
  it("prioriza a última atividade conhecida e recua com relógio inválido", () => {
    expect(intervaloDaRetomada(agora, [horasAtras(300), horasAtras(0.5), null])).toBe(300_000);
    expect(intervaloDaRetomada(agora, [null, undefined, "inválido"])).toBe(300_000);
    expect(intervaloDaRetomada(agora, [horasAtras(-1)])).toBe(300_000);
  });
  it("o perfil de homologação é injetável e limitado", () => {
    expect(intervaloDaRetomada(agora, [horasAtras(200)], [5, 10, 15, 30, 45, 60])).toBe(
      60 * 60_000,
    );
    expect(intervaloDaRetomada(agora, [horasAtras(200)], [5, 10, 15, 30, 45, 999])).toBe(
      360 * 60_000,
    );
  });
  it("a flag desligada conserva cinco minutos; passagem para humano vence a espera", () => {
    const entrada = {
      metadata: { ia_retomada: marcaDeRetomada("pessoa", new Date(horasAtras(200))) },
      lastHandoffAt: null,
      iaAtendendo: true,
      agora,
      atividadeEm: [horasAtras(200)],
    };
    expect(esperaPelaRetomada(entrada)).toBe(new Date(agora.getTime() + 300_000).toISOString());
    expect(esperaPelaRetomada({ ...entrada, adaptativo: true })).toBe(
      new Date(agora.getTime() + 21_600_000).toISOString(),
    );
    expect(
      esperaPelaRetomada({ ...entrada, adaptativo: true, lastHandoffAt: agora.toISOString() }),
    ).toBeNull();
  });
});

describe("fila intercalada", () => {
  it("reserva vagas para os dois extremos mesmo em 1.017 pedidos", () => {
    const antigos = Array.from({ length: 1017 }, (_, i) => ({ id: `antigo-${i}` }));
    const recentes = Array.from({ length: 1017 }, (_, i) => ({ id: `novo-${i}` }));
    const lote = intercalarFila(antigos, recentes, 100);
    expect(lote).toHaveLength(100);
    expect(lote[0]?.id).toBe("novo-0");
    expect(lote.filter((x) => x.id.startsWith("antigo"))).toHaveLength(66);
    expect(lote.filter((x) => x.id.startsWith("novo"))).toHaveLength(34);
    expect(new Set(lote.map((x) => x.id)).size).toBe(100);
    const vencidos = Array.from({ length: 1017 }, (_, i) => ({ id: `vencido-${i}` }));
    expect(intercalarFila(antigos, recentes, 1, vencidos, 1)).toEqual(antigos.slice(0, 1));
    expect(intercalarFila(antigos, recentes, 1, vencidos, 2)).toEqual(vencidos.slice(0, 1));
    expect(intercalarFila(antigos, recentes, 1, vencidos, 0)).toEqual(recentes.slice(0, 1));
  });
  it("deduplica as duas varreduras e usa a capacidade restante", () => {
    const a = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(intercalarFila(a, a, 100).map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(intercalarFila([], a, 2)).toEqual(a.slice(0, 2));
  });
});
