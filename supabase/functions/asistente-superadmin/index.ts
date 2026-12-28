// Edge Function: asistente-superadmin
// Asistente IA autenticado exclusivamente para Súper Admins (Gemini Function Calling).
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';
import { buildCorsHeaders, jsonResponse } from '../_shared/cors.ts';

const GEMINI_BASE_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function descubrirModelosFlashDisponibles(geminiKey: string): Promise<string[]> {
  try {
    const resp = await fetch(`${GEMINI_API_BASE}?key=${encodeURIComponent(geminiKey)}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!resp.ok) return [];
    const data = await resp.json().catch(() => ({}));
    const models = Array.isArray(data?.models) ? data.models : [];
    return models
      .filter((m: Record<string, unknown>) => {
        const name = String(m?.name || '').toLowerCase();
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        return (
          methods.includes('generateContent') &&
          name.includes('flash') &&
          !name.includes('image') &&
          !name.includes('tts') &&
          !name.includes('audio') &&
          !name.includes('live') &&
          !name.includes('robotics')
        );
      })
      .map((m: Record<string, unknown>) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean)
      .sort((a: string, b: string) => b.localeCompare(a));
  } catch {
    return [];
  }
}

async function llamarGeminiConRespaldo(
  geminiKey: string,
  payload: Record<string, unknown>
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const tried = new Set<string>();
  const queue = [...GEMINI_BASE_MODELS];
  let ultimoStatus = 0;
  let ultimoMensaje = '';
  let yaDescubrio = false;

  const intentarModelo = async (modelo: string) => {
    try {
      const resp = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(modelo)}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(18000)
      });
      const json = await resp.json().catch(() => ({}));
      return { ok: resp.ok, status: resp.status, json };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Timeout al conectar con Gemini.';
      return { ok: false, status: 504, json: { error: { message: msg } } };
    }
  };

  for (let i = 0; i < queue.length; i++) {
    const modelo = queue[i];
    if (!modelo || tried.has(modelo)) continue;
    tried.add(modelo);

    let res = await intentarModelo(modelo);
    // Un reintento breve solo en el modelo principal si hay pico temporal de demanda
    if (i === 0 && (res.status === 503 || res.status === 429)) {
      await sleep(700);
      res = await intentarModelo(modelo);
    }

    if (res.ok) {
      return { ok: true, data: res.json as Record<string, unknown> };
    }

    ultimoStatus = res.status;
    ultimoMensaje = String(res.json?.error?.message || `Error Gemini API (${res.status})`);

    if (![404, 429, 500, 503, 504].includes(res.status)) {
      break;
    }

    // Si los modelos base fallan por alta demanda o deprecación, descubrir una vez modelos Flash activos
    if (!yaDescubrio && i === queue.length - 1) {
      yaDescubrio = true;
      const descubiertos = await descubrirModelosFlashDisponibles(geminiKey);
      for (const d of descubiertos) {
        if (!tried.has(d) && !queue.includes(d)) {
          queue.push(d);
          if (queue.length >= 6) break;
        }
      }
    }
  }

  if (ultimoStatus === 503 || ultimoStatus === 429 || /high demand|overloaded|quota/i.test(ultimoMensaje)) {
    return {
      ok: false,
      error: 'Los servidores de Gemini tienen alta demanda en este momento (incluso en los modelos de respaldo). Intenta nuevamente en unos segundos.'
    };
  }
  return { ok: false, error: ultimoMensaje || 'No se pudo conectar con Gemini API.' };
}

const TIPOS_VALIDOS = new Set([
  'panaderia', 'botica', 'restaurante', 'ferreteria', 'ropa', 'general',
  'licoreria', 'libreria', 'minimarket', 'cafeteria', 'veterinaria', 'peluqueria', 'taller'
]);

const GIROS_PALETAS: Record<string, { p: string; s: string }> = {
  panaderia: { p: '#1B4D3E', s: '#D9822B' },
  cafeteria: { p: '#4A2C2A', s: '#C87D55' },
  restaurante: { p: '#8B1E24', s: '#E07A2B' },
  botica: { p: '#0E7490', s: '#10B981' },
  ferreteria: { p: '#B45309', s: '#1E293B' },
  ropa: { p: '#1F2937', s: '#BE185D' },
  licoreria: { p: '#3B0764', s: '#D97706' },
  libreria: { p: '#1D4ED8', s: '#F59E0B' },
  minimarket: { p: '#15803D', s: '#EA580C' },
  veterinaria: { p: '#0F766E', s: '#F97316' },
  peluqueria: { p: '#6D28D9', s: '#EC4899' },
  taller: { p: '#334155', s: '#DC2626' },
  general: { p: '#4F46E5', s: '#F97316' }
};

function normalizarSlug(raw: string): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 40);
}

const TOOL_DECLARATIONS = [
  {
    name: 'listar_negocios',
    description: 'Lista todas las tiendas registradas en la plataforma SaaS con su slug, nombre, giro, plan, estado activo y fecha de vencimiento.',
    parameters: {
      type: 'OBJECT',
      properties: {
        filtro: { type: 'STRING', description: 'Texto opcional para filtrar por nombre, slug o giro.' }
      }
    }
  },
  {
    name: 'obtener_detalle_negocio',
    description: 'Obtiene el detalle completo de una tienda específica por slug o UUID: identidad, diseño hero, ubicación, métodos de pago, gobierno/plan y sus productos actuales.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug (ej. don-roberto) o UUID del negocio.' }
      },
      required: ['slug_o_id']
    }
  },
  {
    name: 'crear_negocio_completo',
    description: 'Crea un negocio nuevo en Supabase junto con su usuario dueño en Auth y configuración inicial de plan, diseño, ubicación y contacto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        nombre_negocio: { type: 'STRING', description: 'Nombre comercial de la tienda.' },
        slug: { type: 'STRING', description: 'Identificador URL en minúsculas con guiones (3-40 chars).' },
        tipo_negocio: { type: 'STRING', description: 'Uno de: panaderia, cafeteria, restaurante, botica, ferreteria, ropa, licoreria, libreria, minimarket, veterinaria, peluqueria, taller, general.' },
        plan: { type: 'STRING', description: 'basico, pro o enterprise.' },
        whatsapp: { type: 'STRING', description: 'Número WhatsApp solo dígitos con código país (ej. 51987654321).' },
        email_dueno: { type: 'STRING', description: 'Correo único del dueño para iniciar sesión en admin.' },
        password: { type: 'STRING', description: 'Contraseña temporal de 12 a 72 caracteres.' },
        email_contacto: { type: 'STRING', description: 'Correo público opcional mostrado en footer.' },
        direccion: { type: 'STRING', description: 'Dirección física del local.' },
        google_maps_url: { type: 'STRING', description: 'Enlace HTTPS de Google Maps oficial.' },
        fecha_vencimiento_plan: { type: 'STRING', description: 'Fecha YYYY-MM-DD opcional.' },
        hero_titulo_custom: { type: 'STRING', description: 'Título atractivo para la portada.' },
        hero_subtitulo_custom: { type: 'STRING', description: 'Subtítulo persuasivo corto.' },
        color_primario: { type: 'STRING', description: 'Hex #RRGGBB opcional (plan Pro/Enterprise).' },
        color_secundario: { type: 'STRING', description: 'Hex #RRGGBB opcional (plan Pro/Enterprise).' }
      },
      required: ['nombre_negocio', 'slug', 'tipo_negocio', 'plan', 'whatsapp', 'email_dueno', 'password']
    }
  },
  {
    name: 'actualizar_configuracion_negocio',
    description: 'Actualiza identidad, textos hero, colores, ubicación/Google Maps, email de contacto, plan comercial o métodos de pago (Yape, Plin, BCP, BBVA) de una tienda existente de forma atómica.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug o UUID de la tienda a modificar.' },
        datos: {
          type: 'OBJECT',
          description: 'Campos de public.negocios a actualizar: nombre, whatsapp, email_contacto, tipo_negocio, direccion, google_maps_url, logo_url (URL https o null para restaurar ícono por defecto), hero_imagen_url (URL o null), hero_titulo_custom, hero_subtitulo_custom, hero_foco, hero_overlay (0-80), color_primario (Hex o null para colores del giro), color_secundario (Hex o null).'
        },
        gobierno: {
          type: 'OBJECT',
          description: 'Campos de plan/gobierno: plan (basico|pro|enterprise), fecha_vencimiento_plan (YYYY-MM-DD o null), motivo_suspension.'
        },
        pagos: {
          type: 'OBJECT',
          description: 'Métodos de pago: pago_titular_nombre, pago_yape_numero (9 digits starting with 9), pago_plin_numero (9 digits), pago_yape_qr_url, pago_banco_bcp_cuenta, pago_banco_bcp_cci (20 digits), pago_banco_bbva_cuenta, pago_banco_bbva_cci (20 digits).'
        }
      },
      required: ['slug_o_id']
    }
  },
  {
    name: 'restaurar_cambio_negocio',
    description: 'Revierte cambios recientes de una tienda usando el historial real de logs_auditoria (antes -> despues), o quita logo y colores personalizados para volver a su diseño original por defecto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug o UUID de la tienda a restaurar.' },
        modo: { type: 'STRING', description: 'ultimo_cambio (deshace la última edición en logs_auditoria), pasos_atras (retrocede N ediciones usando pasos), o volver_a_original_por_defecto (pone logo_url=null, color_primario=null, color_secundario=null).' },
        pasos: { type: 'INTEGER', description: 'Cuando modo sea pasos_atras, cuántas ediciones retroceder (1 a 5, default 1).' }
      },
      required: ['slug_o_id']
    }
  },
  {
    name: 'cambiar_estado_negocio',
    description: 'Activa o suspende una tienda existente (bloqueando o habilitando catálogo público y panel admin).',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug o UUID del negocio.' },
        activo: { type: 'BOOLEAN', description: 'true para activar, false para suspender.' },
        motivo: { type: 'STRING', description: 'Motivo de suspensión cuando activo sea false.' }
      },
      required: ['slug_o_id', 'activo']
    }
  },
  {
    name: 'crear_productos_catalogo',
    description: 'Crea entre 1 y 15 productos optimizados para conversión en una tienda existente (con nombre atractivo, descripción orientada al cliente, presentación, precio, precio_anterior opcional, etiqueta_destacada y categoría).',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug o UUID de la tienda.' },
        productos: {
          type: 'ARRAY',
          description: 'Lista de productos a insertar.',
          items: {
            type: 'OBJECT',
            properties: {
              nombre: { type: 'STRING' },
              descripcion: { type: 'STRING' },
              presentacion: { type: 'STRING', description: 'Ej. Bolsa x 6 unid., Caja 500 g.' },
              precio: { type: 'NUMBER' },
              precio_anterior: { type: 'NUMBER', description: 'Opcional si está en oferta, debe ser mayor a precio.' },
              etiqueta_destacada: { type: 'STRING', description: 'Opcional: nuevo, mas_vendido, oferta, recomendado, edicion_limitada.' },
              categoria: { type: 'STRING' },
              stock: { type: 'INTEGER' }
            },
            required: ['nombre', 'precio', 'categoria']
          }
        }
      },
      required: ['slug_o_id', 'productos']
    }
  },
  {
    name: 'sugerir_y_generar_logo',
    description: 'Genera automáticamente un logo vectorial SVG -> PNG 512x512 en el navegador del Súper Admin y lo sube al Storage oficial asignándolo al negocio.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug_o_id: { type: 'STRING', description: 'Slug o UUID del negocio.' },
        estilo: { type: 'STRING', description: 'minimalista, circular, monograma, emblema o duotono.' },
        color_primario: { type: 'STRING', description: 'Color hexadecimal #RRGGBB acorde al rubro.' },
        color_secundario: { type: 'STRING', description: 'Color de acento hexadecimal #RRGGBB.' },
        iniciales: { type: 'STRING', description: '2 o 3 letras opcionales para el monograma.' }
      },
      required: ['slug_o_id', 'estilo']
    }
  },
  {
    name: 'consultar_auditoria',
    description: 'Consulta los eventos recientes en logs_auditoria para revisar qué cambios se realizaron en la plataforma.',
    parameters: {
      type: 'OBJECT',
      properties: {
        limite: { type: 'INTEGER', description: 'Cantidad máxima de registros (default 15, máx 40).' },
        accion: { type: 'STRING', description: 'Filtro opcional de acción (ej. EDITAR_NEGOCIO, CREAR_NEGOCIO).' }
      }
    }
  }
];

const SYSTEM_PROMPT = `Eres el Asistente IA Ejecutivo del Súper Admin de una plataforma SaaS multi-tenant en Perú de catálogos online, pedidos por WhatsApp, POS y control FEFO.
Tu trabajo es ayudar al dueño de la plataforma (Súper Admin) a crear, configurar, diseñar y poblar tiendas de forma automatizada, ya que los dueños de tiendas NO pueden editar diseño, ubicación, pagos ni plan por su cuenta.

Reglas clave del sistema:
1. Giros soportados: panaderia, cafeteria, restaurante, botica, ferreteria, ropa, licoreria, libreria, minimarket, veterinaria, peluqueria, taller, general.
2. Planes soportados: basico (hasta 30 productos, colores del giro), pro (hasta 300 productos, POS, FEFO, colores propios) y enterprise (ilimitado).
3. Pagos digitales (Perú): Yape/Plin deben ser celulares de 9 dígitos empezando con 9 (ej. 987654321). CCI BCP/BBVA deben ser 20 dígitos. Siempre incluye pago_titular_nombre si configuras billeteras o bancos.
4. Buenas prácticas al crear tiendas y productos para que agraden al cliente:
   - Hero título: directo y aspiracional (5-8 palabras). Hero subtítulo: propuesta de valor + entrega rápida.
   - Logos: elige un estilo acorde al rubro (panaderia/cafeteria -> circular o emblema; ropa/libreria -> monograma o minimalista; minimarket/ferreteria/botica -> duotono o minimalista) con colores armoniosos y buen contraste. Usa la herramienta sugerir_y_generar_logo.
   - Productos: nombres claros, presentación específica ("Bolsa x 6 unid.", "250 ml"), descripciones persuasivas enfocadas en beneficio/sabor/calidad (25-120 caracteres), solo 1 etiqueta_destacada en los productos estrella, y precio_anterior realista solo si hay promoción.
5. Seguridad, restauración y veracidad: NUNCA inventes UUIDs ni digas que hiciste un cambio sin haber llamado antes a la herramienta correspondiente y recibido éxito. Si falta un dato obligatorio (como el correo o contraseña al crear una tienda nueva, salvo que el usuario ya lo dio), pídelo de forma breve y clara antes de llamar crear_negocio_completo. Si el usuario pide "ponle a la normalidad", "como estaba antes", "deshacer", "revertir" o "quitar el logo generado", NUNCA generes otro logo nuevo con sugerir_y_generar_logo: usa restaurar_cambio_negocio (o revisar consultar_auditoria para restaurar exactamente los valores "antes").
6. Responde siempre en español claro, conciso y estructurado con viñetas de lo ejecutado.`;

async function resolverNegocio(adminClient: SupabaseClient, slugOId: string) {
  const ref = String(slugOId || '').trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  let q = adminClient
    .from('negocios')
    .select('id, nombre, slug, tipo_negocio, whatsapp, email_contacto, activo, color_primario, color_secundario, logo_url');
  q = isUuid ? q.eq('id', ref) : q.eq('slug', normalizarSlug(ref));
  const { data, error } = await q.maybeSingle();
  if (error || !data) return null;
  return data;
}

async function ejecutarTool(
  name: string,
  args: Record<string, unknown>,
  ctx: {
    adminClient: SupabaseClient;
    userClient: SupabaseClient;
    caller: { id: string; email?: string | null };
    clientActions: Record<string, unknown>[];
    mutated: { flag: boolean };
  }
) {
  const { adminClient, userClient, caller, clientActions, mutated } = ctx;

  if (name === 'listar_negocios') {
    const { data, error } = await adminClient
      .from('negocios')
      .select('id, nombre, slug, tipo_negocio, whatsapp, activo, created_at, negocios_gobierno(plan, fecha_vencimiento_plan, motivo_suspension)')
      .order('created_at', { ascending: false });
    if (error) return { ok: false, error: error.message };
    const f = String(args.filtro || '').trim().toLowerCase();
    const list = (data || []).filter((n) => {
      if (!f) return true;
      return `${n.nombre} ${n.slug} ${n.tipo_negocio}`.toLowerCase().includes(f);
    });
    return { ok: true, total: list.length, negocios: list };
  }

  if (name === 'obtener_detalle_negocio') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado por ese slug o ID.' };

    const [{ data: negFull }, { data: gob }, { data: pag }, { data: prods }] = await Promise.all([
      adminClient.from('negocios').select('*').eq('id', neg.id).single(),
      adminClient.from('negocios_gobierno').select('*').eq('negocio_id', neg.id).maybeSingle(),
      adminClient.from('negocios_pagos').select('*').eq('negocio_id', neg.id).maybeSingle(),
      adminClient.from('productos').select('id, nombre, precio, precio_anterior, presentacion, etiqueta_destacada, categoria, stock, activo').eq('negocio_id', neg.id).limit(50)
    ]);
    return { ok: true, negocio: negFull, gobierno: gob, pagos: pag, productos: prods || [] };
  }

  if (name === 'crear_negocio_completo') {
    const nombreNegocio = String(args.nombre_negocio || '').trim();
    const slug = normalizarSlug(String(args.slug || ''));
    const rawTipo = String(args.tipo_negocio || 'general').trim().toLowerCase();
    const tipo = TIPOS_VALIDOS.has(rawTipo) ? rawTipo : 'general';
    const rawPlan = String(args.plan || 'basico').trim().toLowerCase();
    const plan = ['basico', 'pro', 'enterprise'].includes(rawPlan) ? rawPlan : 'basico';
    const waDigits = String(args.whatsapp || '').replace(/\D/g, '');
    const emailDueno = String(args.email_dueno || '').trim().toLowerCase();
    const password = String(args.password || '');

    if (!nombreNegocio || !slug || slug.length < 3) return { ok: false, error: 'Nombre y slug válido (>=3 chars) son requeridos.' };
    if (!/^\d{9,15}$/.test(waDigits)) return { ok: false, error: 'WhatsApp debe tener 9 a 15 dígitos.' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailDueno)) return { ok: false, error: 'Correo de dueño inválido.' };
    if (password.length < 12 || password.length > 72) return { ok: false, error: 'La contraseña debe tener entre 12 y 72 caracteres.' };

    const { data: dupSlug } = await adminClient.from('negocios').select('id').eq('slug', slug).maybeSingle();
    if (dupSlug) return { ok: false, error: `Ya existe una tienda con slug "${slug}".` };

    const { data: userCreated, error: userErr } = await adminClient.auth.admin.createUser({
      email: emailDueno,
      password,
      email_confirm: true
    });
    if (userErr || !userCreated?.user?.id) {
      return { ok: false, error: `No se pudo crear usuario dueño: ${userErr?.message || 'error Auth'}` };
    }
    const ownerId = userCreated.user.id;

    try {
      const { data: negRow, error: negErr } = await adminClient
        .from('negocios')
        .insert({
          nombre: nombreNegocio,
          slug,
          whatsapp: waDigits,
          email_contacto: args.email_contacto ? String(args.email_contacto).trim() : null,
          tipo_negocio: tipo,
          direccion: args.direccion ? String(args.direccion).trim().slice(0, 240) : null,
          google_maps_url: args.google_maps_url ? String(args.google_maps_url).trim() : null,
          hero_titulo_custom: args.hero_titulo_custom ? String(args.hero_titulo_custom).trim().slice(0, 140) : null,
          hero_subtitulo_custom: args.hero_subtitulo_custom ? String(args.hero_subtitulo_custom).trim().slice(0, 160) : null,
          color_primario: args.color_primario ? String(args.color_primario).trim() : null,
          color_secundario: args.color_secundario ? String(args.color_secundario).trim() : null,
          owner_id: ownerId,
          activo: true
        })
        .select()
        .single();
      if (negErr || !negRow) throw new Error(negErr?.message || 'Error insertando negocio.');

      const { error: gobErr } = await adminClient.from('negocios_gobierno').insert({
        negocio_id: negRow.id,
        plan,
        fecha_vencimiento_plan: args.fecha_vencimiento_plan ? String(args.fecha_vencimiento_plan).trim() : null
      });
      if (gobErr) {
        await adminClient.from('negocios').delete().eq('id', negRow.id);
        throw new Error(gobErr.message);
      }

      await adminClient.from('logs_auditoria').insert({
        actor_id: caller.id,
        actor_email: caller.email ?? null,
        accion: 'CREAR_NEGOCIO',
        entidad: 'negocios',
        entidad_id: String(negRow.id),
        detalles: { nombre: negRow.nombre, slug: negRow.slug, plan, origen: 'asistente_ia' }
      });

      mutated.flag = true;
      return {
        ok: true,
        negocio_id: negRow.id,
        slug: negRow.slug,
        url_publica: `index.html?tienda=${negRow.slug}`,
        email_dueno: emailDueno
      };
    } catch (err) {
      await adminClient.auth.admin.deleteUser(ownerId).catch(() => {});
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  if (name === 'actualizar_configuracion_negocio') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado.' };

    const { data, error } = await userClient.rpc('superadmin_guardar_negocio_completo', {
      p_negocio_id: neg.id,
      p_payload: {
        datos: args.datos || {},
        gobierno: args.gobierno || {},
        pagos: args.pagos || {}
      }
    });
    if (error) return { ok: false, error: error.message };
    mutated.flag = true;
    return { ok: true, resultado: data };
  }

  if (name === 'restaurar_cambio_negocio') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado.' };

    const modo = String(args.modo || 'ultimo_cambio').trim().toLowerCase();
    if (modo === 'volver_a_original_por_defecto') {
      const { data, error } = await userClient.rpc('superadmin_guardar_negocio_completo', {
        p_negocio_id: neg.id,
        p_payload: {
          datos: {
            logo_url: null,
            color_primario: null,
            color_secundario: null
          }
        }
      });
      if (error) return { ok: false, error: error.message };
      mutated.flag = true;
      return { ok: true, restaurado: { logo_url: null, color_primario: null, color_secundario: null }, resultado: data };
    }

    const pasos = modo === 'pasos_atras'
      ? Math.min(5, Math.max(1, Number(args.pasos || 1)))
      : 1;

    const { data: logs, error: logErr } = await adminClient
      .from('logs_auditoria')
      .select('id, created_at, detalles')
      .eq('accion', 'EDITAR_NEGOCIO')
      .eq('entidad', 'negocios')
      .eq('entidad_id', String(neg.id))
      .order('created_at', { ascending: false })
      .limit(pasos);

    if (logErr) return { ok: false, error: logErr.message };
    if (!logs || !logs.length) {
      return { ok: false, error: 'No hay ediciones previas registradas en auditoría para revertir.' };
    }

    const datosRestaurar: Record<string, unknown> = {};
    for (const row of logs) {
      const antes = (row?.detalles as Record<string, unknown>)?.antes;
      if (antes && typeof antes === 'object' && !Array.isArray(antes)) {
        Object.assign(datosRestaurar, antes as Record<string, unknown>);
      }
    }

    if (!Object.keys(datosRestaurar).length) {
      return { ok: false, error: 'Los registros de auditoría no contienen valores previos para restaurar.' };
    }

    const { data, error } = await userClient.rpc('superadmin_guardar_negocio_completo', {
      p_negocio_id: neg.id,
      p_payload: { datos: datosRestaurar }
    });
    if (error) return { ok: false, error: error.message };
    mutated.flag = true;
    return { ok: true, pasos_revertidos: logs.length, restaurado: datosRestaurar, resultado: data };
  }

  if (name === 'cambiar_estado_negocio') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado.' };
    const { data, error } = await userClient.rpc('superadmin_cambiar_estado_negocio', {
      p_negocio_id: neg.id,
      p_activo: Boolean(args.activo),
      p_motivo: args.motivo ? String(args.motivo) : null
    });
    if (error) return { ok: false, error: error.message };
    mutated.flag = true;
    return { ok: true, resultado: data };
  }

  if (name === 'crear_productos_catalogo') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado.' };
    const items = Array.isArray(args.productos) ? args.productos : [];
    if (!items.length) return { ok: false, error: 'Debes indicar al menos un producto.' };

    const { data, error } = await userClient.rpc('superadmin_crear_productos_lote', {
      p_negocio_id: neg.id,
      p_items: items
    });
    if (error) return { ok: false, error: error.message };
    mutated.flag = true;
    return { ok: true, resultado: data };
  }

  if (name === 'sugerir_y_generar_logo') {
    const neg = await resolverNegocio(adminClient, String(args.slug_o_id || ''));
    if (!neg) return { ok: false, error: 'Negocio no encontrado.' };

    const pal = GIROS_PALETAS[String(neg.tipo_negocio || 'general')] || GIROS_PALETAS.general;
    const estilo = String(args.estilo || 'minimalista').toLowerCase();
    const colorP = /^#[0-9a-f]{6}$/i.test(String(args.color_primario || '')) ? String(args.color_primario).toUpperCase() : (neg.color_primario || pal.p);
    const colorS = /^#[0-9a-f]{6}$/i.test(String(args.color_secundario || '')) ? String(args.color_secundario).toUpperCase() : (neg.color_secundario || pal.s);

    clientActions.push({
      type: 'GENERATE_UPLOAD_LOGO',
      negocio_id: neg.id,
      nombre: neg.nombre,
      slug: neg.slug,
      tipo_negocio: neg.tipo_negocio,
      estilo,
      color_primario: colorP,
      color_secundario: colorS,
      iniciales: args.iniciales ? String(args.iniciales).trim().slice(0, 3) : ''
    });
    mutated.flag = true;
    return {
      ok: true,
      mensaje: `Orden enviada al Estudio de Logos del navegador para generar y subir el logo (${estilo}) en ${neg.nombre} y guardarlo automáticamente.`
    };
  }

  if (name === 'consultar_auditoria') {
    const lim = Math.min(40, Math.max(1, Number(args.limite || 15)));
    let q = adminClient
      .from('logs_auditoria')
      .select('created_at, accion, entidad, entidad_id, actor_email, detalles')
      .order('created_at', { ascending: false })
      .limit(lim);
    if (args.accion) q = q.eq('accion', String(args.accion).trim().toUpperCase());
    const { data, error } = await q;
    if (error) return { ok: false, error: error.message };
    return { ok: true, eventos: data || [] };
  }

  return { ok: false, error: `Herramienta desconocida: ${name}` };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req, 'POST, OPTIONS') });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Método no permitido. Usa POST.' }, 405, 'POST, OPTIONS');
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse(req, { error: 'Variables de entorno Supabase no configuradas.' }, 500, 'POST, OPTIONS');
    }

    const authHeader = req.headers.get('Authorization') ?? '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) return jsonResponse(req, { error: 'Falta token de autorización.' }, 401, 'POST, OPTIONS');

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });

    const { data: userRes, error: authErr } = await userClient.auth.getUser(jwt);
    if (authErr || !userRes?.user?.id) {
      return jsonResponse(req, { error: 'Sesión inválida o expirada.' }, 401, 'POST, OPTIONS');
    }
    const caller = userRes.user;

    const { data: saRow, error: saErr } = await adminClient
      .from('superadmins')
      .select('user_id, activo')
      .eq('user_id', caller.id)
      .eq('activo', true)
      .maybeSingle();

    if (saErr || !saRow) {
      return jsonResponse(req, { error: 'Acceso denegado: no eres Súper Admin activo.' }, 403, 'POST, OPTIONS');
    }

    const geminiKey = Deno.env.get('GEMINI_API_KEY')?.trim();
    if (!geminiKey) {
      return jsonResponse(
        req,
        {
          error: 'El secreto GEMINI_API_KEY aún no está configurado en Supabase Edge Functions Secrets.',
          needs_secret: true
        },
        503,
        'POST, OPTIONS'
      );
    }

    const body = await req.json().catch(() => ({}));
    const mensaje = String(body?.mensaje || '').trim();
    const historial = Array.isArray(body?.historial) ? body.historial.slice(-10) : [];
    if (!mensaje || mensaje.length > 3000) {
      return jsonResponse(req, { error: 'Escribe una instrucción válida (máx. 3000 caracteres).' }, 400, 'POST, OPTIONS');
    }

    const contents: Record<string, unknown>[] = [];
    for (const h of historial) {
      if (h && (h.role === 'user' || h.role === 'model') && typeof h.text === 'string' && h.text.trim()) {
        contents.push({ role: h.role, parts: [{ text: h.text.slice(0, 2000) }] });
      }
    }
    contents.push({ role: 'user', parts: [{ text: mensaje }] });

    const clientActions: Record<string, unknown>[] = [];
    const accionesLog: string[] = [];
    const mutated = { flag: false };
    let finalReply = '';

    for (let step = 0; step < 6; step++) {
      const gemRes = await llamarGeminiConRespaldo(geminiKey, {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        generationConfig: { temperature: 0.35, maxOutputTokens: 1600 }
      });

      if (!gemRes.ok) {
        return jsonResponse(req, { error: gemRes.error }, 502, 'POST, OPTIONS');
      }

      const gemJson = gemRes.data;

      const candidate = gemJson?.candidates?.[0];
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
      const fnCalls = parts.filter((p: Record<string, unknown>) => p.functionCall);

      if (!fnCalls.length) {
        finalReply = parts.map((p: Record<string, unknown>) => p.text || '').join('\n').trim() || 'Listo.';
        break;
      }

      contents.push({ role: 'model', parts });
      const responseParts: Record<string, unknown>[] = [];

      for (const callPart of fnCalls) {
        const fc = callPart.functionCall as { name: string; args?: Record<string, unknown> };
        accionesLog.push(fc.name);
        const toolResult = await ejecutarTool(fc.name, fc.args || {}, {
          adminClient,
          userClient,
          caller: { id: caller.id, email: caller.email },
          clientActions,
          mutated
        });
        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: { result: toolResult }
          }
        });
      }

      contents.push({ role: 'user', parts: responseParts });
    }

    if (!finalReply) {
      finalReply = 'Completé las operaciones solicitadas en la plataforma.';
    }

    return jsonResponse(
      req,
      {
        ok: true,
        reply: finalReply,
        acciones_ejecutadas: accionesLog,
        client_actions: clientActions,
        refrescar_tabla: mutated.flag
      },
      200,
      'POST, OPTIONS'
    );
  } catch (err) {
    console.error('Error asistente-superadmin:', err);
    return jsonResponse(
      req,
      { error: err instanceof Error ? err.message : 'Error interno del asistente IA.' },
      500,
      'POST, OPTIONS'
    );
  }
});
