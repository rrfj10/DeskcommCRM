import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = vi.hoisted(() => ({ supabase: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: auth.supabase }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
import { GET } from "@/app/api/v1/proposals/route";

function banco() {
  const linhas = [
    ...Array.from({ length: 25 }, (_, i) => ({
      id: `p${String(i).padStart(2, "0")}`,
      organization_id: "org-a",
      status: "rascunho",
      pricing_status: "catalog",
      drafted_by_agent_id: "ag",
      created_at: `2026-12-${String(25 - i).padStart(2, "0")}T00:00:00Z`,
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `r${String(i).padStart(2, "0")}`,
      organization_id: "org-a",
      status: "enviada",
      pricing_status: "manual",
      drafted_by_agent_id: null,
      created_at: `2026-11-${String(20 - i).padStart(2, "0")}T00:00:00Z`,
    })),
    {
      id: "outra",
      pricing_status: "missing",
      organization_id: "org-b",
      status: "rascunho",
      drafted_by_agent_id: "ag",
      created_at: "2026-12-31T00:00:00Z",
    },
  ];
  return {
    from: () => {
      const filtros: Array<(r: (typeof linhas)[number]) => boolean> = [];
      let head = false;
      let colunas: string[] = [];
      let inicio = 0;
      let fim = Infinity;
      const query = {
        select: (_col: string, opts?: { head?: boolean }) => {
          colunas = _col.split(",").map((col) => col.trim());
          head = !!opts?.head;
          return query;
        },
        eq: (col: keyof (typeof linhas)[number], valor: unknown) => {
          filtros.push((r) => r[col] === valor);
          return query;
        },
        not: (col: keyof (typeof linhas)[number]) => {
          filtros.push((r) => r[col] !== null);
          return query;
        },
        or: () => {
          filtros.push((r) => r.status !== "rascunho" || r.drafted_by_agent_id === null);
          return query;
        },
        order: () => query,
        limit: (limite: number) => {
          fim = limite - 1;
          return query;
        },
        range: (de: number, ate: number) => {
          inicio = de;
          fim = ate;
          return query;
        },
        then: (resolve: (v: unknown) => unknown) => {
          const filtradas = linhas.filter((r) => filtros.every((f) => f(r)));
          return Promise.resolve({
            data: head
              ? null
              : filtradas
                  .slice(inicio, fim + 1)
                  .map((linha) =>
                    Object.fromEntries(
                      Object.entries(linha).filter(([col]) => colunas.includes(col)),
                    ),
                  ),
            count: filtradas.length,
            error: null,
          }).then(resolve);
        },
      };
      return query;
    },
  };
}

describe("GET propostas paginadas", () => {
  it("prioriza rascunhos da IA em toda a lista e não mistura organizações", async () => {
    auth.supabase = banco();
    const res = await GET(new NextRequest("http://localhost/api/v1/proposals?page=2&limit=20"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.total).toBe(45);
    expect(body.data).toHaveLength(20);
    expect(body.data.slice(0, 5).map((r: { id: string }) => r.id)).toEqual([
      "p20",
      "p21",
      "p22",
      "p23",
      "p24",
    ]);
    expect(body.data[5].id).toBe("r00");
  });
  it.each(["?page=2&limit=20", "?page=1&limit=20&order_by=created_at", ""])(
    "devolve a situação de precificação também no modo %s",
    async (query) => {
      auth.supabase = banco();
      const res = await GET(new NextRequest(`http://localhost/api/v1/proposals${query}`));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.length).toBeGreaterThan(0);
      for (const linha of body.data) {
        expect(linha.pricing_status).toBe(linha.id.startsWith("p") ? "catalog" : "manual");
      }
    },
  );
});
