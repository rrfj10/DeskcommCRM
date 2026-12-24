import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("geração da stack do Portainer", () => {
  it("exige autorização para criar chaves e preserva as existentes", () => {
    const pasta = mkdtempSync(join(tmpdir(), "portainer-chaves-"));
    const executar = (...extras: string[]) => spawnSync("python3", [
      "deploy/portainer/gerar-stack.py", "--domain", "crm.example.test",
      "--owner", "dono@example.test", "--traefik-network", "proxy",
      "--certresolver", "tls", "--saida", pasta, ...extras,
    ], { encoding: "utf8" });
    try {
      const atualizacao = executar();
      expect(atualizacao.status).not.toBe(0);
      expect(atualizacao.stderr).toContain("chaves.env ausente");
      expect(existsSync(join(pasta, "chaves.env"))).toBe(false);
      expect(existsSync(join(pasta, "stack.yml"))).toBe(false);

      expect(executar("--nova-instalacao").status).toBe(0);
      const chaves = readFileSync(join(pasta, "chaves.env"), "utf8");
      expect(executar().status).toBe(0);
      expect(readFileSync(join(pasta, "chaves.env"), "utf8")).toBe(chaves);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});
