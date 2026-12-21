import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O `docker stack deploy` recusa a stack INTEIRA quando um valor de
// `environment` é booleano. `X: ${X:-false}` sem aspas vira booleano depois que
// o gerador troca a variável pelo padrão. Medido em 21/12/2026 na prova do CI:
// nenhum serviço subiu. Leitura por linha porque o projeto não tem parser YAML.

/** Variáveis de ambiente (NOME: valor) cujo valor sem aspas o YAML lê como booleano. */
function booleanos(molde: string): string[] {
  return molde
    .replace(/\$\{[A-Z0-9_]+(?::-([^}]*))?\}/g, (_, padrao?: string) => padrao ?? "valor")
    .split("\n")
    .flatMap((linha) => {
      const achado = linha.match(/^\s+([A-Z][A-Z0-9_]*):\s+(?:true|True|TRUE|false|False|FALSE|yes|no|on|off)\s*(?:#.*)?$/);
      return achado?.[1] ? [achado[1]] : [];
    });
}

describe("ambiente da stack do Portainer", () => {
  const molde = readFileSync("deploy/portainer/stack.yml", "utf8");

  it("nenhuma variável chega ao Docker como booleano", () => {
    expect(booleanos(molde)).toEqual([]);
  });

  it("enxerga a opção que perdeu as aspas", () => {
    const semAspas = molde.replace(/"(\$\{ROUTING_FAST_CONTEXT_ENABLED:-false\})"/, "$1");
    expect(semAspas).not.toBe(molde);
    expect(booleanos(semAspas)).toEqual(["ROUTING_FAST_CONTEXT_ENABLED"]);
  });
});
