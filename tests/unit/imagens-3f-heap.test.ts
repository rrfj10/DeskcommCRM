import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("publicação das imagens da instalação", () => {
  it("fornece ao build do app o mesmo limite de memória da publicação oficial", () => {
    const workflow = readFileSync(".github/workflows/imagens-3f-custom.yml", "utf8");
    const build = workflow.match(/- name: Build e push[\s\S]*?(?=\n  provar:)/)?.[0];
    expect(build).toMatch(/build-args:\s*\|[\s\S]*?NODE_HEAP_MB=6144/);
  });
});
