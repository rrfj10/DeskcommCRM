import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LinksRastreaveis } from "./_linksRastreaveis";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({
  useTelefoneExemplo: () => "+5511999999999",
}));
vi.mock("@/app/actions/settings/linksRastreaveis", () => ({ salvarLinkRastreavel: vi.fn() }));

describe("links rastreáveis", () => {
  it("ordena antes de paginar e mantém as métricas junto ao link", async () => {
    const links = Array.from({ length: 25 }, (_, i) => ({
      id: `id-${i}`,
      organization_id: "org",
      name: `Link ${String(24 - i).padStart(2, "0")}`,
      whatsapp_e164: "+5511999999999",
      message_template: "Olá",
      use_case: "site" as const,
      utm: {},
      enabled: true,
    }));
    const metricas = links.map((l, i) => ({ link_id: l.id, clicks: i, contacts: 0, leads: 0 }));
    const user = userEvent.setup();
    render(<LinksRastreaveis links={links} metricas={metricas} idioma="pt-BR" />);
    expect(screen.getByText("Link 24")).toBeInTheDocument();
    expect(screen.queryByText("Link 00")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Nome/ }));
    const linha = screen.getByText("Link 00").closest("tr");
    expect(linha).not.toBeNull();
    expect(within(linha!).getByText("24")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Link 24")).toBeInTheDocument();
  });
});
