"use client";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminTenantRow {
  id: string;
  slug: string;
  display_name: string;
  legal_name: string | null;
  cnpj: string | null;
  status: string;
  onboarded_at: string | null;
  suspended_at: string | null;
  /** `administrativa` | `cobranca` — a de cobrança não sai pela rota /reactivate. */
  suspended_kind: string | null;
  created_at: string;
  user_count: Array<{ count: number }> | null;
  conversations_count: Array<{ count: number }> | null;
}

export interface AdminTenantsFilters {
  q?: string;
  status?: "active" | "suspended" | "onboarding" | "redacted";
}

interface ListResponse {
  data: AdminTenantRow[];
  meta?: {
    cursor?: string | null;
    has_more?: boolean;
    page?: number;
    page_size?: number;
    total?: number;
    total_pages?: number;
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAdminTenants(filters: AdminTenantsFilters = {}) {
  return useInfiniteQuery({
    queryKey: ["admin", "tenants", filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filters.q) qs.set("q", filters.q);
      if (filters.status) qs.set("status", filters.status);
      if (pageParam) qs.set("cursor", pageParam);
      qs.set("limit", "30");
      return apiClient.get<ListResponse>(`/api/v1/admin/tenants?${qs.toString()}`);
    },
    getNextPageParam: (last) =>
      last.meta?.has_more && last.meta.cursor ? last.meta.cursor : undefined,
    staleTime: 30_000,
  });
}

export type AdminTenantsOrder = "slug" | "display_name" | "created_at";

export function useAdminTenantsPage(
  filters: AdminTenantsFilters = {},
  pagina = 1,
  tamanho = 20,
  ordem?: AdminTenantsOrder,
  direcao: "asc" | "desc" = "asc",
) {
  return useQuery({
    queryKey: ["admin", "tenants", "page", filters, pagina, tamanho, ordem, direcao] as const,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (filters.q) qs.set("q", filters.q);
      if (filters.status) qs.set("status", filters.status);
      qs.set("page", String(pagina));
      qs.set("limit", String(tamanho));
      if (ordem) {
        qs.set("order_by", ordem);
        qs.set("order_dir", direcao);
      }
      return apiClient.get<ListResponse>(`/api/v1/admin/tenants?${qs.toString()}`);
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
