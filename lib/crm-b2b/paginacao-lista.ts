import { z } from "zod";

/** Parâmetros opcionais: chamadas legadas continuam usando o contrato antigo. */
export const paginaListaSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  order_by: z.string(),
  order_dir: z.enum(["asc", "desc"]).default("asc"),
});

export function parametrosDaPagina(
  params: URLSearchParams,
  colunas: readonly string[],
  ordemPadrao = "updated_at",
) {
  if (!params.has("page")) return undefined;
  return paginaListaSchema
    .extend({
      order_by: z
        .string()
        .refine((valor) => colunas.includes(valor))
        .default(ordemPadrao),
    })
    .parse({
      page: params.get("page"),
      limit: params.get("limit") ?? undefined,
      order_by: params.get("order_by") ?? undefined,
      order_dir: params.get("order_dir") ?? undefined,
    });
}
