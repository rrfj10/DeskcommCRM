import { describe, expect, it } from "vitest";
import { parametrosDaPagina } from "./paginacao-lista";

describe("parâmetros da lista de empresas", () => {
  it("preserva o contrato legado quando não há page", () => {
    expect(
      parametrosDaPagina(new URLSearchParams("limit=5"), ["updated_at", "legal_name"]),
    ).toBeUndefined();
  });
  it("valida página, tamanho e colunas de ordenação", () => {
    expect(
      parametrosDaPagina(
        new URLSearchParams("page=2&limit=20&order_by=legal_name&order_dir=desc"),
        ["updated_at", "legal_name"],
      ),
    ).toEqual({ page: 2, limit: 20, order_by: "legal_name", order_dir: "desc" });
    expect(() => parametrosDaPagina(new URLSearchParams("page=0"), ["updated_at"])).toThrow();
    expect(() =>
      parametrosDaPagina(new URLSearchParams("page=1&order_by=organization_id"), ["updated_at"]),
    ).toThrow();
  });
});
