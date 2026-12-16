// Edge Function `limpiar-multimedia`: borra de Storage la multimedia que ya no
// se usa, para que el proyecto quepa en el 1 GB del plan Free.
//
// QUÉ se borra lo decide la base (`multimedia_para_limpiar`, ver
// sql/2026-12-16_90_limpieza_multimedia.sql); aquí solo se ejecuta por la
// Storage API, que es la única vía que borra el archivo real.
// La invoca el cron `limpiar_multimedia` el día 1 de cada mes con la clave
// `x-clave` guardada en Vault.
//
// Despliegue: con el MCP de Supabase (deploy_edge_function, verify_jwt=true).
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// La Storage API acepta listas; en tandas para no mandar cuerpos enormes.
const TANDA = 100;

Deno.serve(async (req) => {
  // Solo el cron conoce esta clave (Vault); la clave anon es pública.
  const { data: ok } = await sb.rpc("limpieza_clave_ok", { clave: req.headers.get("x-clave") ?? "" });
  if (ok !== true) return new Response("no autorizado", { status: 403 });

  const { data, error } = await sb.rpc("multimedia_para_limpiar", { dias: 30 });
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const porBucket = new Map<string, string[]>();
  let bytes = 0;
  for (const f of data ?? []) {
    if (!porBucket.has(f.bucket)) porBucket.set(f.bucket, []);
    porBucket.get(f.bucket)!.push(f.nombre);
    bytes += Number(f.bytes) || 0;
  }

  const resultado: Record<string, { pedidos: number; borrados: number; errores: string[] }> = {};
  for (const [bucket, nombres] of porBucket) {
    const r = { pedidos: nombres.length, borrados: 0, errores: [] as string[] };
    for (let i = 0; i < nombres.length; i += TANDA) {
      const { data: borrados, error: e } = await sb.storage.from(bucket).remove(nombres.slice(i, i + TANDA));
      if (e) r.errores.push(e.message);
      else r.borrados += borrados?.length ?? 0;
    }
    resultado[bucket] = r;
  }
  return Response.json({ mb: Math.round(bytes / 1e5) / 10, resultado });
});
