/**
 * GET /api/v1/admin/incidents (S-11.11)
 *
 * Lists incidents cross-tenant. Requires platform admin.
 * Filters: status (default 'open'), severity, tenant_id.
 * Cursor-based pagination by (created_at desc, id).
 */
import { type NextRequest } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdmin,
} from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const querySchema = z.object({
  status: z.enum(["open", "acknowledged", "resolved"]).default("open"),
  severity: z.enum(["info", "warning", "critical"]).optional(),
  tenant_id: z.string().uuid().optional(),
  cursor: z.string().optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  order_by: z.enum(["created_at", "type", "severity"]).optional(),
  order_dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

interface CursorPayload {
  created_at: string;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function decodeCursor(cursor: string): CursorPayload | null {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as CursorPayload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/admin/incidents
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest) {
  const requestId = randomUUID();

  let adminCtx: Awaited<ReturnType<typeof requirePlatformAdmin>>;
  try {
    adminCtx = await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) {
    return fail("validation_error", "Invalid query params", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const {
    status,
    severity,
    tenant_id,
    cursor,
    limit,
    page: pagina,
    order_by,
    order_dir,
  } = parsed.data;
  if ((pagina !== undefined && cursor) || (pagina === undefined && (order_by || order_dir))) {
    return fail("validation_error", "Invalid query params", 400, { requestId });
  }
  const admin = createAdminClient();
  const cursorPayload = cursor ? decodeCursor(cursor) : null;

  const montarQuery = (paginaDaConsulta?: number) => {
    let query = admin
      .from("incidents")
      .select(
        `id, organization_id, type, severity, payload, status,
        acknowledged_at, acknowledged_by, resolved_at, resolved_by,
        resolution_note, created_at, updated_at,
        organizations!incidents_organization_id_fkey(display_name, slug)`,
        paginaDaConsulta !== undefined ? { count: "exact" } : undefined,
      )
      .eq("status", status);
    if (severity) query = query.eq("severity", severity);
    if (tenant_id) query = query.eq("organization_id", tenant_id);
    if (paginaDaConsulta !== undefined) {
      const campo = order_by ?? "created_at";
      const ascendente = order_dir ? order_dir === "asc" : false;
      query = query
        .order(campo, { ascending: ascendente })
        .order("id", { ascending: true })
        .range((paginaDaConsulta - 1) * limit, paginaDaConsulta * limit - 1);
    } else {
      query = query
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      if (cursorPayload)
        query = query.or(
          `created_at.lt.${cursorPayload.created_at},and(created_at.eq.${cursorPayload.created_at},id.lt.${cursorPayload.id})`,
        );
    }
    return query;
  };
  let paginaRespondida = pagina;
  let totalContado: number | null = null;
  if (paginaRespondida !== undefined) {
    let contagem = admin
      .from("incidents")
      .select("id", { count: "exact", head: true })
      .eq("status", status);
    if (severity) contagem = contagem.eq("severity", severity);
    if (tenant_id) contagem = contagem.eq("organization_id", tenant_id);
    const resultado = await contagem;
    if (resultado.error || resultado.count === null)
      return fail("internal_error", "Failed to count incidents", 500, { requestId });
    totalContado = resultado.count;
    paginaRespondida = Math.min(paginaRespondida, Math.max(1, Math.ceil(totalContado / limit)));
  }
  const { data, error, count } = await montarQuery(paginaRespondida);
  if (error) return fail("internal_error", "Failed to fetch incidents", 500, { requestId });
  // A contagem da consulta de dados é a mais recente, se disponível.
  const totalDaPagina = count ?? totalContado ?? 0;

  const rows = data ?? [];
  const totalPages =
    paginaRespondida !== undefined ? Math.max(1, Math.ceil(totalDaPagina / limit)) : 1;
  const has_more =
    paginaRespondida !== undefined ? paginaRespondida < totalPages : rows.length > limit;
  const page = paginaRespondida !== undefined ? rows : has_more ? rows.slice(0, limit) : rows;

  const nextCursor =
    paginaRespondida === undefined && has_more && page.length > 0
      ? encodeCursor({
          created_at: page[page.length - 1]!.created_at,
          id: page[page.length - 1]!.id,
        })
      : null;

  const shaped = page.map((row) => {
    const org = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
    return {
      ...row,
      organizations: undefined,
      tenant_name: org?.display_name ?? null,
      tenant_slug: org?.slug ?? null,
    };
  });

  void audit({
    action: "platform_admin.incidents_listed",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    requestId,
    bypassedRls: true,
    metadata: { status, severity, tenant_id, count: shaped.length },
  });

  // `meta` vai como OPÇÃO do ok(), não dentro do payload. Passar
  // `ok({ data, meta })` produzia o corpo aninhado `{ data: { data, meta } }`;
  // o hook então lia `page.data` como se fosse a lista e recebia o objeto
  // envelope, renderizando uma linha fantasma sem `created_at`. Aí
  // `formatDistanceToNow(new Date(undefined))` estourava RangeError e a página
  // inteira caía no error boundary — o digest que o usuário via no lugar da
  // tabela, mesmo com zero incidentes cadastrados.
  return ok(shaped, {
    requestId,
    meta:
      paginaRespondida === undefined
        ? { has_more, cursor: nextCursor }
        : {
            has_more,
            cursor: null,
            page: paginaRespondida,
            page_size: limit,
            total: totalDaPagina,
            total_pages: totalPages,
          },
  });
}
