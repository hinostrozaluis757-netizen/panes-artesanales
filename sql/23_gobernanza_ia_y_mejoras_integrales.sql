-- =============================================================================
-- ARCHIVO: sql/23_gobernanza_ia_y_mejoras_integrales.sql
-- DESCRIPCIÓN:
--   1. Columnas comerciales para catálogo (presentacion, precio_anterior,
--      etiqueta_destacada) y correo de contacto configurable (negocios.email_contacto).
--   2. Exclusión real de lotes vencidos en fn_sincronizar_stock_producto, RPC
--      pública obtener_catalogo_publico(uuid) y dar_baja_lote_merma(uuid, uuid).
--   3. Gobernanza estricta: bloquea escrituras directas del dueño de tienda sobre
--      public.negocios, public.negocios_pagos y bucket 'negocios-media'
--      (solo Súper Admin y su Asistente IA pueden modificar diseño, ubicación,
--      métodos de pago y plan).
--   4. RPCs atómicas de Súper Admin:
--      - superadmin_guardar_negocio_completo(uuid, jsonb)
--      - superadmin_cambiar_estado_negocio(uuid, boolean, text)
--      - superadmin_crear_productos_lote(uuid, jsonb)
--   5. Neutralización de sobrecargas legadas y políticas de Storage obsoletas,
--      más optimizaciones RLS e índice idx_lotes_producto_id.
-- =============================================================================

-- 1. Nuevas columnas en negocios y productos
ALTER TABLE public.negocios
  ADD COLUMN IF NOT EXISTS email_contacto text NULL;

ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_email_contacto_chk;

ALTER TABLE public.negocios
  ADD CONSTRAINT negocios_email_contacto_chk
  CHECK (
    email_contacto IS NULL
    OR (
      length(btrim(email_contacto)) <= 120
      AND btrim(email_contacto) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
  );

UPDATE public.negocios
SET email_contacto = 'panes.donroberto@gmail.com'
WHERE slug = 'don-roberto'
  AND (email_contacto IS NULL OR btrim(email_contacto) = '');

ALTER TABLE public.productos
  ADD COLUMN IF NOT EXISTS presentacion text NULL;

ALTER TABLE public.productos
  ADD COLUMN IF NOT EXISTS precio_anterior numeric(10,2) NULL;

ALTER TABLE public.productos
  ADD COLUMN IF NOT EXISTS etiqueta_destacada text NULL;

ALTER TABLE public.productos
  DROP CONSTRAINT IF EXISTS productos_presentacion_chk;

ALTER TABLE public.productos
  ADD CONSTRAINT productos_presentacion_chk
  CHECK (presentacion IS NULL OR length(btrim(presentacion)) <= 60);

ALTER TABLE public.productos
  DROP CONSTRAINT IF EXISTS productos_precio_anterior_chk;

ALTER TABLE public.productos
  ADD CONSTRAINT productos_precio_anterior_chk
  CHECK (precio_anterior IS NULL OR precio_anterior > 0);

ALTER TABLE public.productos
  DROP CONSTRAINT IF EXISTS productos_etiqueta_destacada_chk;

ALTER TABLE public.productos
  ADD CONSTRAINT productos_etiqueta_destacada_chk
  CHECK (
    etiqueta_destacada IS NULL
    OR etiqueta_destacada IN ('nuevo', 'mas_vendido', 'oferta', 'recomendado', 'edicion_limitada')
  );

CREATE INDEX IF NOT EXISTS idx_lotes_producto_id
  ON public.lotes (producto_id);

-- 2. Stock vigente sin lotes vencidos en sincronización + catálogo público + merma
CREATE OR REPLACE FUNCTION public.fn_sincronizar_stock_producto()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_producto_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_producto_id := OLD.producto_id;
  ELSE
    v_producto_id := NEW.producto_id;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.producto_id IS DISTINCT FROM NEW.producto_id THEN
    UPDATE public.productos
    SET stock = COALESCE((
      SELECT SUM(l.cantidad_actual)::integer
      FROM public.lotes l
      WHERE l.producto_id = OLD.producto_id
        AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
    ), 0)
    WHERE id = OLD.producto_id;
  END IF;

  UPDATE public.productos
  SET stock = COALESCE((
    SELECT SUM(l.cantidad_actual)::integer
    FROM public.lotes l
    WHERE l.producto_id = v_producto_id
      AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
  ), 0)
  WHERE id = v_producto_id;

  RETURN COALESCE(NEW, OLD);
END;
$fn$;

REVOKE ALL ON FUNCTION public.fn_sincronizar_stock_producto() FROM PUBLIC, anon, authenticated;

UPDATE public.productos p
SET stock = COALESCE((
  SELECT SUM(l.cantidad_actual)::integer
  FROM public.lotes l
  WHERE l.producto_id = p.id
    AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= (now() AT TIME ZONE 'America/Lima')::date)
), 0)
WHERE EXISTS (
  SELECT 1 FROM public.lotes l WHERE l.producto_id = p.id
);

CREATE OR REPLACE FUNCTION public.obtener_tienda_publica(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT jsonb_build_object(
    'id', n.id,
    'nombre', n.nombre,
    'slug', n.slug,
    'whatsapp', n.whatsapp,
    'email_contacto', n.email_contacto,
    'logo_url', n.logo_url,
    'tipo_negocio', n.tipo_negocio,
    'direccion', n.direccion,
    'google_maps_url', n.google_maps_url,
    'hero_imagen_url', n.hero_imagen_url,
    'hero_titulo_custom', n.hero_titulo_custom,
    'hero_subtitulo_custom', n.hero_subtitulo_custom,
    'hero_foco', n.hero_foco,
    'hero_overlay', n.hero_overlay,
    'color_primario', CASE WHEN public.obtener_plan_negocio(n.id) IN ('pro', 'enterprise') THEN n.color_primario ELSE NULL END,
    'color_secundario', CASE WHEN public.obtener_plan_negocio(n.id) IN ('pro', 'enterprise') THEN n.color_secundario ELSE NULL END
  )
  FROM public.negocios n
  WHERE n.slug = lower(btrim(COALESCE(p_slug, '')))
    AND n.activo = true
  LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.obtener_tienda_publica(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_tienda_publica(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.obtener_catalogo_publico(p_negocio_id uuid)
RETURNS TABLE (
  id uuid,
  negocio_id uuid,
  nombre text,
  descripcion text,
  presentacion text,
  precio numeric,
  precio_anterior numeric,
  etiqueta_destacada text,
  categoria text,
  imagen_url text,
  codigo_qr text,
  stock integer,
  activo boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_plan text;
BEGIN
  IF p_negocio_id IS NULL OR NOT public.fn_negocio_esta_activo(p_negocio_id) THEN
    RETURN;
  END IF;

  v_plan := public.obtener_plan_negocio(p_negocio_id);

  RETURN QUERY
  SELECT
    pr.id,
    pr.negocio_id,
    pr.nombre,
    pr.descripcion,
    pr.presentacion,
    pr.precio,
    pr.precio_anterior,
    pr.etiqueta_destacada,
    pr.categoria,
    pr.imagen_url,
    pr.codigo_qr,
    CASE
      WHEN v_plan IN ('pro', 'enterprise') AND EXISTS (
        SELECT 1 FROM public.lotes l
        WHERE l.producto_id = pr.id
          AND l.negocio_id = p_negocio_id
      ) THEN COALESCE((
        SELECT SUM(l.cantidad_actual)::integer
        FROM public.lotes l
        WHERE l.producto_id = pr.id
          AND l.negocio_id = p_negocio_id
          AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
      ), 0)
      ELSE GREATEST(0, COALESCE(pr.stock, 0))
    END AS stock,
    pr.activo,
    pr.created_at
  FROM public.productos pr
  WHERE pr.negocio_id = p_negocio_id
    AND pr.activo = true
  ORDER BY pr.categoria ASC NULLS LAST, pr.nombre ASC;
END;
$fn$;

REVOKE ALL ON FUNCTION public.obtener_catalogo_publico(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_catalogo_publico(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.dar_baja_lote_merma(
  p_lote_id uuid,
  p_negocio_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_lote record;
  v_cantidad_baja integer;
  v_nuevo_stock integer;
BEGIN
  IF (select auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para dar de baja un lote.';
  END IF;

  IF p_lote_id IS NULL OR p_negocio_id IS NULL THEN
    RAISE EXCEPTION 'Falta el identificador del lote o del negocio.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.negocios n
    WHERE n.id = p_negocio_id
      AND n.owner_id = (select auth.uid())
      AND n.activo = true
  ) THEN
    RAISE EXCEPTION 'No tienes permisos sobre el inventario de este negocio.';
  END IF;

  IF public.obtener_plan_negocio(p_negocio_id) NOT IN ('pro', 'enterprise') THEN
    RAISE EXCEPTION 'La gestión de lotes FEFO requiere Plan Pro o Enterprise.';
  END IF;

  SELECT l.id, l.producto_id, l.codigo_lote, l.cantidad_actual, l.fecha_vencimiento
  INTO v_lote
  FROM public.lotes l
  WHERE l.id = p_lote_id
    AND l.negocio_id = p_negocio_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lote no encontrado en el negocio activo.';
  END IF;

  v_cantidad_baja := COALESCE(v_lote.cantidad_actual, 0);
  IF v_cantidad_baja <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'cantidad_baja', 0, 'stock_actual', (
      SELECT stock FROM public.productos WHERE id = v_lote.producto_id
    ));
  END IF;

  UPDATE public.lotes
  SET cantidad_actual = 0
  WHERE id = v_lote.id;

  SELECT stock INTO v_nuevo_stock
  FROM public.productos
  WHERE id = v_lote.producto_id;

  INSERT INTO public.logs_auditoria (
    actor_id, actor_email, accion, entidad, entidad_id, detalles
  )
  VALUES (
    (select auth.uid()),
    (select auth.jwt() ->> 'email'),
    'MERMA_LOTE',
    'lotes',
    v_lote.id::text,
    jsonb_build_object(
      'negocio_id', p_negocio_id,
      'producto_id', v_lote.producto_id,
      'codigo_lote', v_lote.codigo_lote,
      'cantidad_baja', v_cantidad_baja,
      'fecha_vencimiento', v_lote.fecha_vencimiento
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'lote_id', v_lote.id,
    'cantidad_baja', v_cantidad_baja,
    'stock_actual', COALESCE(v_nuevo_stock, 0)
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.dar_baja_lote_merma(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dar_baja_lote_merma(uuid, uuid) TO authenticated;

-- 3. Protección estricta: solo Súper Admin puede modificar negocios, pagos y media
CREATE OR REPLACE FUNCTION public.proteger_columnas_negocios()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF coalesce((select auth.jwt()) ->> 'role', '') = 'authenticated' AND NOT public.es_superadmin() THEN
    RAISE EXCEPTION 'La configuración de la tienda (diseño, ubicación, pagos y plan) solo puede modificarse desde el Súper Admin o su Asistente IA.';
  END IF;

  IF coalesce((select auth.jwt()) ->> 'role', '') = 'authenticated' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'No está permitido modificar id en negocios.';
    END IF;
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'No está permitido modificar owner_id en negocios.';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'No está permitido modificar created_at en negocios.';
    END IF;
  END IF;

  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.proteger_columnas_negocios() FROM PUBLIC, anon, authenticated;

-- 4. RPCs atómicas de Súper Admin y Asistente IA
CREATE OR REPLACE FUNCTION public.superadmin_cambiar_estado_negocio(
  p_negocio_id uuid,
  p_activo boolean,
  p_motivo text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_motivo text;
  v_neg record;
BEGIN
  IF NOT public.es_superadmin() THEN
    RAISE EXCEPTION 'Acceso denegado: requiere privilegios de Súper Admin.';
  END IF;

  IF p_negocio_id IS NULL OR p_activo IS NULL THEN
    RAISE EXCEPTION 'Debe indicar el negocio y el nuevo estado activo.';
  END IF;

  SELECT id, nombre, slug INTO v_neg FROM public.negocios WHERE id = p_negocio_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Negocio no encontrado.';
  END IF;

  v_motivo := CASE
    WHEN p_activo = true THEN NULL
    ELSE COALESCE(NULLIF(left(btrim(COALESCE(p_motivo, '')), 250), ''), 'Suspendido por administración')
  END;

  UPDATE public.negocios
  SET activo = p_activo
  WHERE id = p_negocio_id;

  INSERT INTO public.negocios_gobierno (negocio_id, motivo_suspension, updated_at)
  VALUES (p_negocio_id, v_motivo, now())
  ON CONFLICT (negocio_id) DO UPDATE SET
    motivo_suspension = EXCLUDED.motivo_suspension,
    updated_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'id', p_negocio_id,
    'nombre', v_neg.nombre,
    'slug', v_neg.slug,
    'activo', p_activo,
    'motivo_suspension', v_motivo
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.superadmin_cambiar_estado_negocio(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.superadmin_cambiar_estado_negocio(uuid, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.superadmin_guardar_negocio_completo(
  p_negocio_id uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_datos jsonb;
  v_gob jsonb;
  v_pag jsonb;
  v_cur public.negocios%ROWTYPE;
  v_cur_gob public.negocios_gobierno%ROWTYPE;
  v_cur_pag public.negocios_pagos%ROWTYPE;
  v_has_gob boolean := false;
  v_has_pag boolean := false;
  v_new_slug text;
  v_new_nombre text;
  v_new_wa text;
  v_new_plan text;
  v_new_fecha date;
  v_new_motivo text;
  v_new_overlay smallint;
  v_res_neg jsonb;
BEGIN
  IF NOT public.es_superadmin() THEN
    RAISE EXCEPTION 'Acceso denegado: requiere privilegios de Súper Admin.';
  END IF;

  IF p_negocio_id IS NULL OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Parámetros inválidos para guardar el negocio.';
  END IF;

  SELECT * INTO v_cur FROM public.negocios WHERE id = p_negocio_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El negocio especificado no existe.';
  END IF;

  v_datos := COALESCE(p_payload -> 'datos', '{}'::jsonb);
  IF jsonb_typeof(v_datos) <> 'object' THEN v_datos := '{}'::jsonb; END IF;

  v_new_nombre := CASE
    WHEN v_datos ? 'nombre' THEN btrim(COALESCE(v_datos ->> 'nombre', ''))
    ELSE v_cur.nombre
  END;
  IF length(v_new_nombre) < 2 OR length(v_new_nombre) > 120 THEN
    RAISE EXCEPTION 'El nombre comercial debe tener entre 2 y 120 caracteres.';
  END IF;

  v_new_slug := CASE
    WHEN v_datos ? 'slug' THEN lower(btrim(COALESCE(v_datos ->> 'slug', '')))
    ELSE v_cur.slug
  END;
  IF v_new_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(v_new_slug) < 3 OR length(v_new_slug) > 40 THEN
    RAISE EXCEPTION 'El slug debe usar minúsculas, números y guiones (3 a 40 caracteres).';
  END IF;

  v_new_wa := CASE
    WHEN v_datos ? 'whatsapp' THEN regexp_replace(btrim(COALESCE(v_datos ->> 'whatsapp', '')), '[^0-9]', '', 'g')
    ELSE v_cur.whatsapp
  END;
  IF v_new_wa = '' OR length(v_new_wa) < 9 OR length(v_new_wa) > 15 THEN
    RAISE EXCEPTION 'WhatsApp debe contener entre 9 y 15 dígitos.';
  END IF;

  v_new_overlay := CASE
    WHEN v_datos ? 'hero_overlay' AND NULLIF(btrim(COALESCE(v_datos ->> 'hero_overlay', '')), '') IS NOT NULL
      THEN LEAST(80, GREATEST(0, (v_datos ->> 'hero_overlay')::integer))::smallint
    ELSE COALESCE(v_cur.hero_overlay, 35)
  END;

  UPDATE public.negocios SET
    nombre = v_new_nombre,
    slug = v_new_slug,
    whatsapp = v_new_wa,
    email_contacto = CASE WHEN v_datos ? 'email_contacto' THEN NULLIF(btrim(COALESCE(v_datos ->> 'email_contacto', '')), '') ELSE email_contacto END,
    tipo_negocio = CASE WHEN v_datos ? 'tipo_negocio' AND NULLIF(btrim(COALESCE(v_datos ->> 'tipo_negocio', '')), '') IS NOT NULL THEN lower(btrim(v_datos ->> 'tipo_negocio')) ELSE tipo_negocio END,
    direccion = CASE WHEN v_datos ? 'direccion' THEN NULLIF(left(btrim(COALESCE(v_datos ->> 'direccion', '')), 240), '') ELSE direccion END,
    google_maps_url = CASE WHEN v_datos ? 'google_maps_url' THEN NULLIF(btrim(COALESCE(v_datos ->> 'google_maps_url', '')), '') ELSE google_maps_url END,
    logo_url = CASE WHEN v_datos ? 'logo_url' THEN NULLIF(btrim(COALESCE(v_datos ->> 'logo_url', '')), '') ELSE logo_url END,
    hero_imagen_url = CASE WHEN v_datos ? 'hero_imagen_url' THEN NULLIF(btrim(COALESCE(v_datos ->> 'hero_imagen_url', '')), '') ELSE hero_imagen_url END,
    hero_titulo_custom = CASE WHEN v_datos ? 'hero_titulo_custom' THEN NULLIF(left(btrim(COALESCE(v_datos ->> 'hero_titulo_custom', '')), 140), '') ELSE hero_titulo_custom END,
    hero_subtitulo_custom = CASE WHEN v_datos ? 'hero_subtitulo_custom' THEN NULLIF(left(btrim(COALESCE(v_datos ->> 'hero_subtitulo_custom', '')), 160), '') ELSE hero_subtitulo_custom END,
    hero_foco = CASE WHEN v_datos ? 'hero_foco' AND NULLIF(btrim(COALESCE(v_datos ->> 'hero_foco', '')), '') IS NOT NULL THEN btrim(v_datos ->> 'hero_foco') ELSE COALESCE(hero_foco, 'center') END,
    hero_overlay = v_new_overlay,
    color_primario = CASE WHEN v_datos ? 'color_primario' THEN NULLIF(btrim(COALESCE(v_datos ->> 'color_primario', '')), '') ELSE color_primario END,
    color_secundario = CASE WHEN v_datos ? 'color_secundario' THEN NULLIF(btrim(COALESCE(v_datos ->> 'color_secundario', '')), '') ELSE color_secundario END,
    activo = CASE WHEN v_datos ? 'activo' AND (v_datos -> 'activo') IN ('true'::jsonb, 'false'::jsonb) THEN (v_datos ->> 'activo')::boolean ELSE activo END
  WHERE id = p_negocio_id
  RETURNING to_jsonb(negocios.*) INTO v_res_neg;

  v_gob := p_payload -> 'gobierno';
  IF v_gob IS NOT NULL AND jsonb_typeof(v_gob) = 'object' AND v_gob <> '{}'::jsonb THEN
    SELECT * INTO v_cur_gob FROM public.negocios_gobierno WHERE negocio_id = p_negocio_id FOR UPDATE;
    v_has_gob := FOUND;

    v_new_plan := CASE
      WHEN v_gob ? 'plan' AND NULLIF(btrim(COALESCE(v_gob ->> 'plan', '')), '') IS NOT NULL
        THEN lower(btrim(v_gob ->> 'plan'))
      ELSE COALESCE(v_cur_gob.plan, 'basico')
    END;
    IF v_new_plan NOT IN ('basico', 'pro', 'enterprise') THEN
      RAISE EXCEPTION 'Plan comercial inválido (solo basico, pro o enterprise).';
    END IF;

    v_new_fecha := CASE
      WHEN v_gob ? 'fecha_vencimiento_plan' THEN NULLIF(btrim(COALESCE(v_gob ->> 'fecha_vencimiento_plan', '')), '')::date
      WHEN v_has_gob THEN v_cur_gob.fecha_vencimiento_plan
      ELSE NULL
    END;

    v_new_motivo := CASE
      WHEN v_gob ? 'motivo_suspension' THEN NULLIF(left(btrim(COALESCE(v_gob ->> 'motivo_suspension', '')), 250), '')
      WHEN v_has_gob THEN v_cur_gob.motivo_suspension
      ELSE NULL
    END;

    INSERT INTO public.negocios_gobierno (negocio_id, plan, fecha_vencimiento_plan, motivo_suspension, updated_at)
    VALUES (p_negocio_id, v_new_plan, v_new_fecha, v_new_motivo, now())
    ON CONFLICT (negocio_id) DO UPDATE SET
      plan = EXCLUDED.plan,
      fecha_vencimiento_plan = EXCLUDED.fecha_vencimiento_plan,
      motivo_suspension = EXCLUDED.motivo_suspension,
      updated_at = now();
  END IF;

  v_pag := p_payload -> 'pagos';
  IF v_pag IS NOT NULL AND jsonb_typeof(v_pag) = 'object' AND v_pag <> '{}'::jsonb THEN
    SELECT * INTO v_cur_pag FROM public.negocios_pagos WHERE negocio_id = p_negocio_id FOR UPDATE;
    v_has_pag := FOUND;

    INSERT INTO public.negocios_pagos (
      negocio_id, pago_titular_nombre, pago_yape_numero, pago_yape_qr_url, pago_plin_numero,
      pago_banco_bcp_cuenta, pago_banco_bcp_cci, pago_banco_bbva_cuenta, pago_banco_bbva_cci, updated_at
    )
    VALUES (
      p_negocio_id,
      CASE WHEN v_pag ? 'pago_titular_nombre' THEN NULLIF(btrim(COALESCE(v_pag ->> 'pago_titular_nombre', '')), '') WHEN v_has_pag THEN v_cur_pag.pago_titular_nombre ELSE NULL END,
      CASE WHEN v_pag ? 'pago_yape_numero' THEN NULLIF(regexp_replace(COALESCE(v_pag ->> 'pago_yape_numero', ''), '[^0-9]', '', 'g'), '') WHEN v_has_pag THEN v_cur_pag.pago_yape_numero ELSE NULL END,
      CASE WHEN v_pag ? 'pago_yape_qr_url' THEN NULLIF(btrim(COALESCE(v_pag ->> 'pago_yape_qr_url', '')), '') WHEN v_has_pag THEN v_cur_pag.pago_yape_qr_url ELSE NULL END,
      CASE WHEN v_pag ? 'pago_plin_numero' THEN NULLIF(regexp_replace(COALESCE(v_pag ->> 'pago_plin_numero', ''), '[^0-9]', '', 'g'), '') WHEN v_has_pag THEN v_cur_pag.pago_plin_numero ELSE NULL END,
      CASE WHEN v_pag ? 'pago_banco_bcp_cuenta' THEN NULLIF(btrim(COALESCE(v_pag ->> 'pago_banco_bcp_cuenta', '')), '') WHEN v_has_pag THEN v_cur_pag.pago_banco_bcp_cuenta ELSE NULL END,
      CASE WHEN v_pag ? 'pago_banco_bcp_cci' THEN NULLIF(regexp_replace(COALESCE(v_pag ->> 'pago_banco_bcp_cci', ''), '[^0-9]', '', 'g'), '') WHEN v_has_pag THEN v_cur_pag.pago_banco_bcp_cci ELSE NULL END,
      CASE WHEN v_pag ? 'pago_banco_bbva_cuenta' THEN NULLIF(btrim(COALESCE(v_pag ->> 'pago_banco_bbva_cuenta', '')), '') WHEN v_has_pag THEN v_cur_pag.pago_banco_bbva_cuenta ELSE NULL END,
      CASE WHEN v_pag ? 'pago_banco_bbva_cci' THEN NULLIF(regexp_replace(COALESCE(v_pag ->> 'pago_banco_bbva_cci', ''), '[^0-9]', '', 'g'), '') WHEN v_has_pag THEN v_cur_pag.pago_banco_bbva_cci ELSE NULL END,
      now()
    )
    ON CONFLICT (negocio_id) DO UPDATE SET
      pago_titular_nombre = EXCLUDED.pago_titular_nombre,
      pago_yape_numero = EXCLUDED.pago_yape_numero,
      pago_yape_qr_url = EXCLUDED.pago_yape_qr_url,
      pago_plin_numero = EXCLUDED.pago_plin_numero,
      pago_banco_bcp_cuenta = EXCLUDED.pago_banco_bcp_cuenta,
      pago_banco_bcp_cci = EXCLUDED.pago_banco_bcp_cci,
      pago_banco_bbva_cuenta = EXCLUDED.pago_banco_bbva_cuenta,
      pago_banco_bbva_cci = EXCLUDED.pago_banco_bbva_cci,
      updated_at = now();
  END IF;

  RETURN jsonb_build_object('ok', true, 'negocio', v_res_neg, 'plan', public.obtener_plan_negocio(p_negocio_id));
END;
$fn$;

REVOKE ALL ON FUNCTION public.superadmin_guardar_negocio_completo(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.superadmin_guardar_negocio_completo(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.superadmin_crear_productos_lote(
  p_negocio_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_item jsonb;
  v_nombre text;
  v_precio numeric(10,2);
  v_precio_ant numeric(10,2);
  v_stock integer;
  v_cat text;
  v_desc text;
  v_pres text;
  v_etiqueta text;
  v_creados jsonb := '[]'::jsonb;
  v_new_id uuid;
BEGIN
  IF NOT public.es_superadmin() THEN
    RAISE EXCEPTION 'Acceso denegado: requiere privilegios de Súper Admin.';
  END IF;

  IF p_negocio_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.negocios WHERE id = p_negocio_id) THEN
    RAISE EXCEPTION 'Negocio no encontrado.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Debe enviar entre 1 y 30 productos para crear.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_nombre := btrim(COALESCE(v_item ->> 'nombre', ''));
    IF length(v_nombre) < 2 OR length(v_nombre) > 120 THEN
      RAISE EXCEPTION 'Cada producto debe tener nombre entre 2 y 120 caracteres.';
    END IF;

    v_precio := round(COALESCE((v_item ->> 'precio')::numeric, -1), 2);
    IF v_precio <= 0 THEN
      RAISE EXCEPTION 'El precio de "%" debe ser mayor a 0.', v_nombre;
    END IF;

    v_precio_ant := NULLIF(btrim(COALESCE(v_item ->> 'precio_anterior', '')), '')::numeric;
    IF v_precio_ant IS NOT NULL AND v_precio_ant <= 0 THEN v_precio_ant := NULL; END IF;

    v_stock := GREATEST(0, COALESCE(NULLIF(btrim(COALESCE(v_item ->> 'stock', '')), '')::integer, 20));
    v_cat := COALESCE(NULLIF(btrim(COALESCE(v_item ->> 'categoria', '')), ''), 'General');
    v_desc := NULLIF(left(btrim(COALESCE(v_item ->> 'descripcion', '')), 500), '');
    v_pres := NULLIF(left(btrim(COALESCE(v_item ->> 'presentacion', '')), 60), '');
    v_etiqueta := NULLIF(lower(btrim(COALESCE(v_item ->> 'etiqueta_destacada', ''))), '');
    IF v_etiqueta IS NOT NULL AND v_etiqueta NOT IN ('nuevo', 'mas_vendido', 'oferta', 'recomendado', 'edicion_limitada') THEN
      v_etiqueta := NULL;
    END IF;

    INSERT INTO public.productos (
      negocio_id, nombre, descripcion, presentacion, precio, precio_anterior,
      etiqueta_destacada, categoria, stock, activo
    )
    VALUES (
      p_negocio_id, v_nombre, v_desc, v_pres, v_precio, v_precio_ant,
      v_etiqueta, v_cat, v_stock, true
    )
    RETURNING id INTO v_new_id;

    v_creados := v_creados || jsonb_build_array(jsonb_build_object(
      'id', v_new_id, 'nombre', v_nombre, 'precio', v_precio, 'categoria', v_cat, 'stock', v_stock
    ));
  END LOOP;

  INSERT INTO public.logs_auditoria (actor_id, actor_email, accion, entidad, entidad_id, detalles)
  VALUES (
    (select auth.uid()),
    (select auth.jwt() ->> 'email'),
    'CREAR_PRODUCTOS_LOTE',
    'productos',
    p_negocio_id::text,
    jsonb_build_object('cantidad', jsonb_array_length(v_creados), 'productos', v_creados)
  );

  RETURN jsonb_build_object('ok', true, 'creados', v_creados);
END;
$fn$;

REVOKE ALL ON FUNCTION public.superadmin_crear_productos_lote(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.superadmin_crear_productos_lote(uuid, jsonb) TO authenticated;
