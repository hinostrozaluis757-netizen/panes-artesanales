// ARCHIVO: supabase/functions/eliminar-negocio/index.ts
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';
import { buildCorsHeaders, jsonResponse } from '../_shared/cors.ts';

const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;
const PAGE_SIZE = 1000;
const SNAPSHOT_TTL_MS = 15 * 60 * 1000;

function esUsuarioNoEncontrado(err: { status?: number; message?: string } | null): boolean {
  if (!err) return false;
  if (err.status === 404) return true;
  const msg = String(err.message || '').toLowerCase();
  return (
    msg.includes('not found') ||
    msg.includes('user not found') ||
    msg.includes('no existe')
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function calcularSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

function generarTokenAleatorio(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

async function fetchAllByEqPaginated(
  supabaseAdmin: SupabaseClient,
  table: string,
  filterCol: string,
  filterVal: string,
  orderCol = 'id'
): Promise<Record<string, unknown>[]> {
  const allRows: Record<string, unknown>[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select('*')
      .eq(filterCol, filterVal)
      .order(orderCol, { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Error paginando ${table}: ${error.message}`);
    }

    const chunk = (data as Record<string, unknown>[] | null) ?? [];
    allRows.push(...chunk);

    if (chunk.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return allRows;
}

async function listarRutasStoragePorPrefijo(
  supabaseAdmin: SupabaseClient,
  bucket: string,
  prefix: string
): Promise<string[]> {
  const rutas: string[] = [];
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  let offset = 0;

  while (true) {
    const { data, error } = await supabaseAdmin.storage
      .from(bucket)
      .list(cleanPrefix, { limit: PAGE_SIZE, offset });

    if (error) {
      throw new Error(`Error listando bucket ${bucket}/${cleanPrefix}: ${error.message}`);
    }

    const items = data ?? [];
    for (const item of items) {
      if (!item?.name) continue;
      const fullPath = cleanPrefix ? `${cleanPrefix}/${item.name}` : item.name;
      // Si es carpeta (id null en list() de Supabase Storage), descender recursivamente
      if (item.id === null) {
        const subRutas = await listarRutasStoragePorPrefijo(supabaseAdmin, bucket, fullPath);
        rutas.push(...subRutas);
      } else {
        rutas.push(fullPath);
      }
    }

    if (items.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return rutas;
}

function extraerRutaDeUrlBucket(urlVal: unknown, bucket: string): string | null {
  const raw = String(urlVal ?? '').trim();
  if (!raw || raw.includes('..')) return null;
  if (!/^https?:\/\//i.test(raw)) {
    return raw.replace(/^\/+/, '');
  }
  try {
    const parsed = new URL(raw);
    const markers = [
      `/storage/v1/object/public/${bucket}/`,
      `/storage/v1/object/sign/${bucket}/`,
      `/storage/v1/object/authenticated/${bucket}/`,
    ];
    for (const marker of markers) {
      const idx = parsed.pathname.indexOf(marker);
      if (idx !== -1) {
        const rel = decodeURIComponent(parsed.pathname.slice(idx + marker.length)).replace(/^\/+/, '');
        return rel && !rel.includes('..') ? rel : null;
      }
    }
  } catch (_) {
    // ignorar URL malformada
  }
  return null;
}

async function borrarRutasStorageEnLotes(
  supabaseAdmin: SupabaseClient,
  bucket: string,
  rutas: string[]
): Promise<{ removed: number; errors: string[] }> {
  const unicas = [...new Set(rutas.map((r) => r.trim()).filter(Boolean))];
  if (!unicas.length) return { removed: 0, errors: [] };

  let removed = 0;
  const errors: string[] = [];
  const BATCH_SIZE = 100;

  for (let i = 0; i < unicas.length; i += BATCH_SIZE) {
    const batch = unicas.slice(i, i + BATCH_SIZE);
    const { error } = await supabaseAdmin.storage.from(bucket).remove(batch);
    if (error) {
      errors.push(`${bucket}: ${error.message}`);
    } else {
      removed += batch.length;
    }
  }

  return { removed, errors };
}

async function fetchPedidoItemsPaginated(
  supabaseAdmin: SupabaseClient,
  pedidoIds: string[]
): Promise<Record<string, unknown>[]> {
  const allItems: Record<string, unknown>[] = [];
  const ID_BATCH_SIZE = 200;

  for (let i = 0; i < pedidoIds.length; i += ID_BATCH_SIZE) {
    const batchIds = pedidoIds.slice(i, i + ID_BATCH_SIZE);
    let offset = 0;

    while (true) {
      const { data, error } = await supabaseAdmin
        .from('pedido_items')
        .select('*')
        .in('pedido_id', batchIds)
        .order('id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) {
        throw new Error(`Error paginando pedido_items: ${error.message}`);
      }

      const chunk = (data as Record<string, unknown>[] | null) ?? [];
      allItems.push(...chunk);

      if (chunk.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }
  }

  return allItems;
}

Deno.serve(async (req: Request): Promise<Response> => {
  // 1. Soporte CORS completo (preflight OPTIONS)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: buildCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Método no permitido. Usa POST.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    console.error('Faltan variables de entorno requeridas en eliminar-negocio.');
    return jsonResponse(
      req,
      { error: 'Configuración incompleta del servicio en el servidor.' },
      500
    );
  }

  // 2. Verificación Zero-Trust del JWT del llamador
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return jsonResponse(req, { error: 'No autorizado.' }, 403);
  }

  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return jsonResponse(req, { error: 'No autorizado.' }, 403);
  }

  const supabaseAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user: caller },
    error: callerError,
  } = await supabaseAuthClient.auth.getUser(jwt);

  if (callerError || !caller?.id) {
    if (callerError) console.error('Error validando JWT en eliminar-negocio:', callerError);
    return jsonResponse(req, { error: 'No autorizado.' }, 403);
  }

  // 3. Cliente service_role y verificación en tabla public.superadmins
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: superadminRow, error: superadminError } = await supabaseAdmin
    .from('superadmins')
    .select('user_id, rol, activo')
    .eq('user_id', caller.id)
    .eq('activo', true)
    .maybeSingle();

  if (superadminError || !superadminRow) {
    if (superadminError) console.error('Error verificando superadmins en eliminar-negocio:', superadminError);
    return jsonResponse(req, { error: 'No autorizado.' }, 403);
  }

  // 4. Parseo de entrada (se ignora cualquier owner_id del body; se usa solo el de la DB)
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, { error: 'El cuerpo de la petición debe ser JSON válido.' }, 400);
  }

  const negocioId = String(body?.negocio_id ?? '').trim();
  const accion = String(body?.accion ?? '').trim().toLowerCase();

  if (!negocioId) {
    return jsonResponse(req, { error: 'El campo negocio_id es obligatorio.' }, 400);
  }

  if (accion !== 'snapshot' && accion !== 'eliminar') {
    return jsonResponse(
      req,
      { error: 'Acción inválida. Valores permitidos: "snapshot" o "eliminar".' },
      400
    );
  }

  // 5. Consultar negocio objetivo desde la base de datos
  const { data: negocio, error: findError } = await supabaseAdmin
    .from('negocios')
    .select('*')
    .eq('id', negocioId)
    .maybeSingle();

  if (findError) {
    console.error('Error consultando negocio en eliminar-negocio:', findError);
    return jsonResponse(req, { error: 'No se pudo consultar el negocio solicitado.' }, 500);
  }

  if (!negocio) {
    return jsonResponse(req, { error: 'Negocio no encontrado.' }, 404);
  }

  // ===========================================================================
  // PASO A: SNAPSHOT (SOLO LECTURA + REGISTRO EN AUDITORÍA + TOKEN TEMPORAL)
  // ===========================================================================
  if (accion === 'snapshot') {
    try {
      const [
        { data: gobierno, error: gobError },
        { data: pagos, error: pagosError },
        productos,
        lotes,
        pedidos,
      ] = await Promise.all([
        supabaseAdmin
          .from('negocios_gobierno')
          .select('*')
          .eq('negocio_id', negocio.id)
          .maybeSingle(),
        supabaseAdmin
          .from('negocios_pagos')
          .select('*')
          .eq('negocio_id', negocio.id)
          .maybeSingle(),
        fetchAllByEqPaginated(supabaseAdmin, 'productos', 'negocio_id', String(negocio.id)),
        fetchAllByEqPaginated(supabaseAdmin, 'lotes', 'negocio_id', String(negocio.id)),
        fetchAllByEqPaginated(supabaseAdmin, 'pedidos', 'negocio_id', String(negocio.id)),
      ]);

      if (gobError) {
        throw new Error(`Error consultando negocios_gobierno: ${gobError.message}`);
      }
      if (pagosError) {
        throw new Error(`Error consultando negocios_pagos: ${pagosError.message}`);
      }

      const pedidoIds = pedidos
        .map((p) => String(p.id ?? ''))
        .filter(Boolean);
      const pedidoItems = await fetchPedidoItemsPaginated(supabaseAdmin, pedidoIds);

      const snapshot = {
        meta: {
          generado_en: new Date().toISOString(),
          generado_por: caller.email ?? caller.id,
          negocio_id: negocio.id,
          slug: negocio.slug,
        },
        negocio,
        negocios_gobierno: gobierno ?? null,
        negocios_pagos: pagos ?? null,
        productos,
        lotes,
        pedidos,
        pedido_items: pedidoItems,
      };

      const snapshotJson = JSON.stringify(snapshot);
      const snapshotBytes = new TextEncoder().encode(snapshotJson);

      if (snapshotBytes.length > MAX_SNAPSHOT_BYTES) {
        return jsonResponse(
          req,
          {
            error: 'El respaldo del negocio supera el límite de 20 MB. El borrado deberá realizarse manualmente.',
          },
          413
        );
      }

      const sha256 = await calcularSha256Hex(snapshotBytes);
      const snapshotToken = generarTokenAleatorio();

      const { error: auditSnapError } = await supabaseAdmin
        .from('logs_auditoria')
        .insert({
          actor_id: caller.id,
          actor_email: caller.email ?? null,
          accion: 'SNAPSHOT_NEGOCIO',
          entidad: 'negocios',
          entidad_id: String(negocio.id),
          detalles: {
            nombre: negocio.nombre,
            slug: negocio.slug,
            sha256,
            snapshot_token: snapshotToken,
            bytes: snapshotBytes.length,
            conteos: {
              productos: productos.length,
              lotes: lotes.length,
              pedidos: pedidos.length,
              pedido_items: pedidoItems.length,
              tiene_pagos: Boolean(pagos),
            },
          },
        });

      if (auditSnapError) {
        console.error('Error registrando SNAPSHOT_NEGOCIO en logs_auditoria:', auditSnapError);
        return jsonResponse(
          req,
          { error: 'No se pudo registrar el respaldo en la bitácora de auditoría.' },
          500
        );
      }

      return jsonResponse(
        req,
        {
          snapshot,
          sha256,
          snapshot_token: snapshotToken,
        },
        200
      );
    } catch (err) {
      console.error('Error generando snapshot en eliminar-negocio:', err);
      return jsonResponse(
        req,
        { error: 'No se pudo generar el respaldo completo del negocio.' },
        500
      );
    }
  }

  // ===========================================================================
  // PASO B: ELIMINACIÓN VERIFICADA (SLUG + TOKEN VIGENTE + ANTI AUTO-BORRADO)
  // ===========================================================================
  const confirmarSlug = String(body?.confirmar_slug ?? '').trim();
  const snapshotToken = String(body?.snapshot_token ?? '').trim();

  if (!confirmarSlug || confirmarSlug !== String(negocio.slug ?? '')) {
    return jsonResponse(
      req,
      { error: 'El slug de confirmación no coincide exactamente con el negocio.' },
      400
    );
  }

  if (!snapshotToken) {
    return jsonResponse(
      req,
      { error: 'Debes generar y descargar el respaldo antes de eliminar el negocio.' },
      400
    );
  }

  // Bloqueo crítico Anti-Suicidio usando exclusivamente negocio.owner_id de la base
  if (negocio.owner_id && String(negocio.owner_id) === String(caller.id)) {
    return jsonResponse(
      req,
      { error: 'No puedes eliminar tu propia cuenta de Súper Admin.' },
      400
    );
  }

  // Verificar snapshot_token emitido para este mismo negocio hace menos de 15 minutos
  const limiteIso = new Date(Date.now() - SNAPSHOT_TTL_MS).toISOString();
  const { data: snapLogs, error: snapFindError } = await supabaseAdmin
    .from('logs_auditoria')
    .select('id, detalles, created_at')
    .eq('accion', 'SNAPSHOT_NEGOCIO')
    .eq('entidad', 'negocios')
    .eq('entidad_id', String(negocio.id))
    .gte('created_at', limiteIso)
    .order('created_at', { ascending: false })
    .limit(20);

  if (snapFindError) {
    console.error('Error validando snapshot_token en logs_auditoria:', snapFindError);
    return jsonResponse(req, { error: 'No se pudo validar el token de respaldo.' }, 500);
  }

  const snapValido = (snapLogs || []).find((row) => {
    const det = row?.detalles as Record<string, unknown> | undefined;
    return det && String(det.snapshot_token ?? '') === snapshotToken;
  });

  if (!snapValido) {
    return jsonResponse(
      req,
      { error: 'El token de respaldo es inválido o expiró (máximo 15 minutos). Genera un nuevo respaldo.' },
      400
    );
  }

  const snapDetalles = (snapValido.detalles ?? {}) as Record<string, unknown>;
  const conteosSnapshot = snapDetalles.conteos ?? {};
  const sha256Snapshot = snapDetalles.sha256 ?? null;

  // 0. Recopilar rutas de Storage antes de la cascada en PostgreSQL
  const storageTargets = {
    productos: new Set<string>(),
    negociosMedia: new Set<string>(),
    comprobantes: new Set<string>(),
  };
  const storageListErrors: string[] = [];

  try {
    const heroPath = extraerRutaDeUrlBucket(negocio.hero_imagen_url, 'negocios-media');
    if (heroPath) storageTargets.negociosMedia.add(heroPath);
    const logoPath = extraerRutaDeUrlBucket(negocio.logo_url, 'negocios-media');
    if (logoPath) storageTargets.negociosMedia.add(logoPath);

    const [productosRows, pedidosRows, listProd, listMedia, listComp] = await Promise.all([
      fetchAllByEqPaginated(supabaseAdmin, 'productos', 'negocio_id', String(negocio.id)),
      fetchAllByEqPaginated(supabaseAdmin, 'pedidos', 'negocio_id', String(negocio.id)),
      listarRutasStoragePorPrefijo(supabaseAdmin, 'productos', String(negocio.id)).catch((e) => {
        storageListErrors.push(e instanceof Error ? e.message : String(e));
        return [];
      }),
      listarRutasStoragePorPrefijo(supabaseAdmin, 'negocios-media', String(negocio.id)).catch((e) => {
        storageListErrors.push(e instanceof Error ? e.message : String(e));
        return [];
      }),
      listarRutasStoragePorPrefijo(supabaseAdmin, 'comprobantes', String(negocio.id)).catch((e) => {
        storageListErrors.push(e instanceof Error ? e.message : String(e));
        return [];
      }),
    ]);

    for (const p of productosRows) {
      const path = extraerRutaDeUrlBucket(p.imagen_url, 'productos');
      if (path) storageTargets.productos.add(path);
    }
    for (const ped of pedidosRows) {
      const path = extraerRutaDeUrlBucket(ped.comprobante_url, 'comprobantes');
      if (path) storageTargets.comprobantes.add(path);
    }
    listProd.forEach((p) => storageTargets.productos.add(p));
    listMedia.forEach((p) => storageTargets.negociosMedia.add(p));
    listComp.forEach((p) => storageTargets.comprobantes.add(p));
  } catch (collectErr) {
    storageListErrors.push(collectErr instanceof Error ? collectErr.message : String(collectErr));
  }

  // 1. Borrar primero el negocio (la cascada limpia negocios_gobierno, negocios_pagos, productos, lotes, pedidos y pedido_items)
  const { error: deleteNegocioError } = await supabaseAdmin
    .from('negocios')
    .delete()
    .eq('id', negocio.id);

  if (deleteNegocioError) {
    console.error('Error eliminando negocio en PostgreSQL:', deleteNegocioError);
    return jsonResponse(
      req,
      { error: 'No se pudo eliminar el negocio de la base de datos.' },
      500
    );
  }

  // 1b. Limpiar archivos huérfanos del inquilino en los buckets de Storage
  const [resProdStorage, resMediaStorage, resCompStorage] = await Promise.all([
    borrarRutasStorageEnLotes(supabaseAdmin, 'productos', [...storageTargets.productos]),
    borrarRutasStorageEnLotes(supabaseAdmin, 'negocios-media', [...storageTargets.negociosMedia]),
    borrarRutasStorageEnLotes(supabaseAdmin, 'comprobantes', [...storageTargets.comprobantes]),
  ]);

  const storageErrors = [
    ...storageListErrors,
    ...resProdStorage.errors,
    ...resMediaStorage.errors,
    ...resCompStorage.errors,
  ];
  const storageCleanupResumen = {
    productos_eliminados: resProdStorage.removed,
    negocios_media_eliminados: resMediaStorage.removed,
    comprobantes_eliminados: resCompStorage.removed,
    errores: storageErrors,
  };

  // 2. Solo después del borrado en DB, eliminar el usuario de Auth si no es superadmin ni administra otros negocios
  const ownerIdToDelete = negocio.owner_id ? String(negocio.owner_id) : null;
  let ownerAuthDeleted = false;
  const warnings: string[] = [];

  if (storageErrors.length > 0) {
    warnings.push('El negocio fue eliminado, pero algunos archivos en Storage no pudieron limpiarse automáticamente.');
  }

  if (ownerIdToDelete) {
    const [{ data: ownerSuperadmin, error: saCheckErr }, { count: otrosNegociosCount, error: countErr }] = await Promise.all([
      supabaseAdmin
        .from('superadmins')
        .select('user_id')
        .eq('user_id', ownerIdToDelete)
        .maybeSingle(),
      supabaseAdmin
        .from('negocios')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', ownerIdToDelete),
    ]);

    if (saCheckErr) {
      console.error('Error verificando superadmins para owner:', saCheckErr);
      warnings.push('El negocio fue eliminado, pero no se pudo verificar si el dueño pertenece a superadmins para eliminar su usuario en Auth.');
    } else if (ownerSuperadmin) {
      warnings.push('El negocio fue eliminado; la cuenta del dueño se conserva porque pertenece a Súper Admin.');
    } else if (countErr) {
      console.error('Error comprobando otros negocios del dueño:', countErr);
      warnings.push('El negocio fue eliminado, pero no se pudo verificar si el dueño tiene otros negocios para borrar su usuario en Auth.');
    } else if ((otrosNegociosCount ?? 0) > 0) {
      warnings.push('El negocio fue eliminado; el usuario dueño conserva su cuenta en Auth porque administra otros negocios.');
    } else {
      const { error: deleteUserError } = await supabaseAdmin.auth.admin.deleteUser(ownerIdToDelete);
      if (deleteUserError && !esUsuarioNoEncontrado(deleteUserError)) {
        console.error('Error eliminando usuario en Auth tras borrar negocio:', deleteUserError);
        warnings.push('El negocio fue eliminado, pero ocurrió un problema al borrar el usuario dueño en Auth. Revísalo manualmente.');
      } else {
        ownerAuthDeleted = true;
      }
    }
  }

  const warning = warnings.length ? warnings.join(' ') : null;

  // 3. Registrar ELIMINAR_NEGOCIO en logs_auditoria (sin abortar el 200 si falla el log)
  const { error: auditDeleteError } = await supabaseAdmin
    .from('logs_auditoria')
    .insert({
      actor_id: caller.id,
      actor_email: caller.email ?? null,
      accion: 'ELIMINAR_NEGOCIO',
      entidad: 'negocios',
      entidad_id: String(negocio.id),
      detalles: {
        nombre: negocio.nombre,
        slug: negocio.slug,
        owner_id: ownerIdToDelete,
        owner_auth_deleted: ownerAuthDeleted,
        warning,
        sha256_snapshot: sha256Snapshot,
        conteos: conteosSnapshot,
        storage_cleanup: storageCleanupResumen,
      },
    });

  if (auditDeleteError) {
    console.error('Error registrando ELIMINAR_NEGOCIO en logs_auditoria:', auditDeleteError);
  }

  return jsonResponse(
    req,
    {
      deleted: true,
      negocio_id: negocio.id,
      nombre: negocio.nombre,
      slug: negocio.slug,
      owner_auth_deleted: ownerAuthDeleted,
      warning,
    },
    200
  );
});
