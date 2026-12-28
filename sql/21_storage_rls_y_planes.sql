-- ARCHIVO: sql/21_storage_rls_y_planes.sql
-- =============================================================================
-- FASE 3: STORAGE MULTI-TENANT, RPC PÚBLICA POR SLUG Y LÍMITES POR PLAN
-- =============================================================================
-- Prerrequisitos: sql/10, sql/11, sql/12, sql/16, sql/18, sql/19, sql/20.
-- Contenido:
--   1. Buckets 'productos' (público) y 'comprobantes' (privado) con políticas RLS
--      estrictas aisladas por <negocio_id>/...
--   2. Actualiza registrar_pedido_seguro exigiendo <negocio_id>/pedidos/<uuid>.<ext>.
--   3. Reemplaza anon_select_negocios_activos por RPC pública obtener_tienda_publica(slug)
--      y helper SECURITY DEFINER fn_negocio_esta_activo(uuid).
--   4. Implementa límites comerciales por plan ('basico', 'pro', 'enterprise') en RLS
--      y funciones RPC:
--      - Básico: máx. 30 productos, sin POS físico, sin lotes FEFO, sin colores custom.
--      - Pro: máx. 300 productos, con POS físico, lotes FEFO y colores custom.
--      - Enterprise: ilimitado.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. HELPERS DE GOBERNANZA POR NEGOCIO Y PLAN
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_negocio_esta_activo(p_negocio_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.negocios n
    WHERE n.id = p_negocio_id
      AND n.activo = true
  );
$$;

REVOKE ALL ON FUNCTION public.fn_negocio_esta_activo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_negocio_esta_activo(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.obtener_plan_negocio(p_negocio_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT CASE
        WHEN lower(btrim(g.plan)) IN ('basico', 'pro', 'enterprise') THEN lower(btrim(g.plan))
        ELSE 'basico'
      END
      FROM public.negocios_gobierno g
      WHERE g.negocio_id = p_negocio_id
      LIMIT 1
    ),
    'basico'
  );
$$;

REVOKE ALL ON FUNCTION public.obtener_plan_negocio(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtener_plan_negocio(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_colores_permitidos_por_plan(
  p_negocio_id uuid,
  p_color_primario text,
  p_color_secundario text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
  v_old_prim text;
  v_old_sec text;
BEGIN
  v_plan := public.obtener_plan_negocio(p_negocio_id);
  IF v_plan IN ('pro', 'enterprise') THEN
    RETURN true;
  END IF;

  IF p_color_primario IS NULL AND p_color_secundario IS NULL THEN
    RETURN true;
  END IF;

  -- Si el negocio ya tenía colores previos antes de bajar a Básico, permite guardar otros
  -- campos (como ubicación) mientras los colores no intenten modificarse.
  SELECT n.color_primario, n.color_secundario
  INTO v_old_prim, v_old_sec
  FROM public.negocios n
  WHERE n.id = p_negocio_id;

  RETURN (p_color_primario IS NOT DISTINCT FROM v_old_prim)
     AND (p_color_secundario IS NOT DISTINCT FROM v_old_sec);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_colores_permitidos_por_plan(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_colores_permitidos_por_plan(uuid, text, text) TO authenticated;

-- =============================================================================
-- 2. BUCKETS DE STORAGE ('productos' y 'comprobantes') Y POLÍTICAS RLS
-- =============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'productos',
    'productos',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
  ),
  (
    'comprobantes',
    'comprobantes',
    false,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
  )
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Limpieza previa de políticas en storage.objects para productos y comprobantes
DO $$
DECLARE
  r_pol record;
BEGIN
  FOR r_pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        policyname LIKE 'productos\_%' ESCAPE '\'
        OR policyname LIKE 'comprobantes\_%' ESCAPE '\'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', r_pol.policyname);
  END LOOP;
END $$;

-- 2.1. Políticas para bucket 'productos'
CREATE POLICY "productos_public_select"
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'productos');

CREATE POLICY "productos_owner_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'productos'
    AND position('..' in name) = 0
    AND name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/prod-[0-9]+-[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png)$'
    AND EXISTS (
      SELECT 1
      FROM public.negocios n
      WHERE n.id::text = (storage.foldername(name))[1]
        AND n.owner_id = auth.uid()
        AND n.activo = true
    )
  );

CREATE POLICY "productos_owner_update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'productos'
    AND position('..' in name) = 0
    AND EXISTS (
      SELECT 1
      FROM public.negocios n
      WHERE n.id::text = (storage.foldername(name))[1]
        AND n.owner_id = auth.uid()
        AND n.activo = true
    )
  )
  WITH CHECK (
    bucket_id = 'productos'
    AND position('..' in name) = 0
    AND name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/prod-[0-9]+-[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png)$'
    AND EXISTS (
      SELECT 1
      FROM public.negocios n
      WHERE n.id::text = (storage.foldername(name))[1]
        AND n.owner_id = auth.uid()
        AND n.activo = true
    )
  );

CREATE POLICY "productos_owner_delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'productos'
    AND position('..' in name) = 0
    AND EXISTS (
      SELECT 1
      FROM public.negocios n
      WHERE n.id::text = (storage.foldername(name))[1]
        AND n.owner_id = auth.uid()
        AND n.activo = true
    )
  );

CREATE POLICY "productos_superadmin_all"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (bucket_id = 'productos' AND public.es_superadmin())
  WITH CHECK (bucket_id = 'productos' AND public.es_superadmin());

-- 2.2. Políticas para bucket privado 'comprobantes' (<negocio_id>/pedidos/<uuid>.<ext>)
CREATE POLICY "comprobantes_anon_insert"
  ON storage.objects
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    bucket_id = 'comprobantes'
    AND position('..' in name) = 0
    AND name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/pedidos/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(webp|jpg|jpeg|png)$'
    AND public.fn_negocio_esta_activo(((storage.foldername(name))[1])::uuid)
  );

CREATE POLICY "comprobantes_owner_select"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'comprobantes'
    AND position('..' in name) = 0
    AND (
      EXISTS (
        SELECT 1
        FROM public.negocios n
        WHERE n.id::text = (storage.foldername(name))[1]
          AND n.owner_id = auth.uid()
      )
      OR (
        name ~ '^pedidos/'
        AND EXISTS (
          SELECT 1
          FROM public.pedidos p
          JOIN public.negocios n ON n.id = p.negocio_id
          WHERE n.owner_id = auth.uid()
            AND p.comprobante_url = name
        )
      )
    )
  );

CREATE POLICY "comprobantes_owner_delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'comprobantes'
    AND position('..' in name) = 0
    AND EXISTS (
      SELECT 1
      FROM public.negocios n
      WHERE n.id::text = (storage.foldername(name))[1]
        AND n.owner_id = auth.uid()
        AND n.activo = true
    )
  );

CREATE POLICY "comprobantes_superadmin_all"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (bucket_id = 'comprobantes' AND public.es_superadmin())
  WITH CHECK (bucket_id = 'comprobantes' AND public.es_superadmin());

-- =============================================================================
-- 3. RESTRICCIÓN DE anon SOBRE public.negocios + RPC PÚBLICA POR SLUG
-- =============================================================================
DROP POLICY IF EXISTS "anon_select_negocios_activos" ON public.negocios;

-- Actualizar política pública de productos para usar helper SECURITY DEFINER
DROP POLICY IF EXISTS "anon_select_productos_activos" ON public.productos;
CREATE POLICY "anon_select_productos_activos"
  ON public.productos
  FOR SELECT
  TO anon, authenticated
  USING (
    activo = true
    AND public.fn_negocio_esta_activo(negocio_id)
  );

-- Si existiera aún anon_insert_pedidos sin 16b, actualizarla para usar helper
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pedidos' AND policyname = 'anon_insert_pedidos'
  ) THEN
    DROP POLICY IF EXISTS "anon_insert_pedidos" ON public.pedidos;
    CREATE POLICY "anon_insert_pedidos"
      ON public.pedidos
      FOR INSERT
      TO anon, authenticated
      WITH CHECK (public.fn_negocio_esta_activo(negocio_id));
  END IF;
END $$;

-- RPC pública segura: resuelve exactamente UNA tienda activa por slug sin exponer owner_id ni listar inquilinos
CREATE OR REPLACE FUNCTION public.obtener_tienda_publica(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id', n.id,
    'nombre', n.nombre,
    'slug', n.slug,
    'whatsapp', n.whatsapp,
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
$$;

REVOKE ALL ON FUNCTION public.obtener_tienda_publica(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_tienda_publica(text) TO anon, authenticated;

-- =============================================================================
-- 4. LÍMITES POR PLAN EN RLS Y FUNCIONES DE NEGOCIO
-- =============================================================================
-- 4.1. public.negocios: impedir personalización de colores en plan 'basico'
DROP POLICY IF EXISTS "owner_update_negocios" ON public.negocios;
CREATE POLICY "owner_update_negocios"
  ON public.negocios
  FOR UPDATE
  TO authenticated
  USING (owner_id = auth.uid() AND activo = true)
  WITH CHECK (
    owner_id = auth.uid()
    AND public.fn_colores_permitidos_por_plan(id, color_primario, color_secundario)
  );

-- 4.2. public.productos: límites 30 (basico), 300 (pro), ilimitado (enterprise)
DROP POLICY IF EXISTS "owner_manage_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_select_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_insert_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_update_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_delete_productos" ON public.productos;

CREATE POLICY "owner_select_productos"
  ON public.productos
  FOR SELECT
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

CREATE POLICY "owner_insert_productos"
  ON public.productos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND (
      CASE public.obtener_plan_negocio(negocio_id)
        WHEN 'basico' THEN (SELECT count(*) FROM public.productos pr WHERE pr.negocio_id = productos.negocio_id) < 30
        WHEN 'pro' THEN (SELECT count(*) FROM public.productos pr WHERE pr.negocio_id = productos.negocio_id) < 300
        ELSE true
      END
    )
  );

CREATE POLICY "owner_update_productos"
  ON public.productos
  FOR UPDATE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  )
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

CREATE POLICY "owner_delete_productos"
  ON public.productos
  FOR DELETE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

-- Guard atómico contra condiciones de carrera al crear productos simultáneamente en el límite del plan
DROP TRIGGER IF EXISTS trg_validar_limite_productos_plan ON public.productos;
DROP FUNCTION IF EXISTS public.fn_validar_limite_productos_plan();

CREATE OR REPLACE FUNCTION public.fn_validar_limite_productos_plan()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
  v_total integer;
BEGIN
  IF NEW.negocio_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Serializa altas concurrentes de productos del mismo negocio
  PERFORM 1 FROM public.negocios WHERE id = NEW.negocio_id FOR UPDATE;

  v_plan := public.obtener_plan_negocio(NEW.negocio_id);
  IF v_plan = 'enterprise' THEN
    RETURN NEW;
  END IF;

  SELECT count(*)::integer INTO v_total
  FROM public.productos
  WHERE negocio_id = NEW.negocio_id;

  IF v_plan = 'basico' AND v_total >= 30 THEN
    RAISE EXCEPTION 'Has alcanzado el límite de 30 productos del Plan Básico. Actualiza a Pro o Enterprise.';
  END IF;

  IF v_plan = 'pro' AND v_total >= 300 THEN
    RAISE EXCEPTION 'Has alcanzado el límite de 300 productos del Plan Pro. Actualiza a Enterprise.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_validar_limite_productos_plan() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_validar_limite_productos_plan
  BEFORE INSERT
  ON public.productos
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validar_limite_productos_plan();

-- 4.3. public.pedidos: impedir ventas Presenciales (POS) en plan 'basico'
DROP POLICY IF EXISTS "owner_manage_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_select_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_insert_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_update_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_delete_pedidos" ON public.pedidos;

CREATE POLICY "owner_select_pedidos"
  ON public.pedidos
  FOR SELECT
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

CREATE POLICY "owner_insert_pedidos"
  ON public.pedidos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND (
      tipo_entrega <> 'Presencial'
      OR public.obtener_plan_negocio(negocio_id) IN ('pro', 'enterprise')
    )
  );

CREATE POLICY "owner_update_pedidos"
  ON public.pedidos
  FOR UPDATE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  )
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

CREATE POLICY "owner_delete_pedidos"
  ON public.pedidos
  FOR DELETE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

-- 4.4. public.lotes: mutaciones de Lotes FEFO habilitadas únicamente en Pro y Enterprise
DROP POLICY IF EXISTS "owner_insert_lotes" ON public.lotes;
CREATE POLICY "owner_insert_lotes"
  ON public.lotes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND public.obtener_plan_negocio(negocio_id) IN ('pro', 'enterprise')
  );

DROP POLICY IF EXISTS "owner_update_lotes" ON public.lotes;
CREATE POLICY "owner_update_lotes"
  ON public.lotes
  FOR UPDATE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND public.obtener_plan_negocio(negocio_id) IN ('pro', 'enterprise')
  )
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND public.obtener_plan_negocio(negocio_id) IN ('pro', 'enterprise')
  );

DROP POLICY IF EXISTS "owner_delete_lotes" ON public.lotes;
CREATE POLICY "owner_delete_lotes"
  ON public.lotes
  FOR DELETE
  TO authenticated
  USING (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
    AND public.obtener_plan_negocio(negocio_id) IN ('pro', 'enterprise')
  );

-- 4.5. Refuerzo en RPCs POS para validar Plan Pro / Enterprise
CREATE OR REPLACE FUNCTION public.descontar_stock_pos(
  p_producto_id uuid,
  p_negocio_id uuid,
  p_cantidad int
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_nombre text;
  v_stock_actual integer;
  v_nuevo_stock integer;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_lote record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para descontar stock.';
  END IF;

  IF p_cantidad IS NULL OR p_cantidad <= 0 THEN
    RAISE EXCEPTION 'La cantidad a descontar debe ser mayor a 0.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.negocios
    WHERE id = p_negocio_id
      AND owner_id = auth.uid()
      AND activo = true
  ) THEN
    RAISE EXCEPTION 'No tienes permisos sobre el inventario de este negocio.';
  END IF;

  IF public.obtener_plan_negocio(p_negocio_id) NOT IN ('pro', 'enterprise') THEN
    RAISE EXCEPTION 'El módulo POS físico requiere Plan Pro o Enterprise.';
  END IF;

  SELECT nombre, stock
  INTO v_nombre, v_stock_actual
  FROM public.productos
  WHERE id = p_producto_id
    AND negocio_id = p_negocio_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Producto no encontrado en el negocio activo.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.lotes
    WHERE producto_id = p_producto_id
      AND negocio_id = p_negocio_id
  ) INTO v_tiene_lotes;

  IF v_tiene_lotes THEN
    v_restante := p_cantidad;

    FOR v_lote IN
      SELECT id, cantidad_actual
      FROM public.lotes
      WHERE producto_id = p_producto_id
        AND negocio_id = p_negocio_id
        AND cantidad_actual > 0
        AND (fecha_vencimiento IS NULL OR fecha_vencimiento >= v_hoy_lima)
      ORDER BY fecha_vencimiento ASC NULLS LAST, fecha_ingreso ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_restante <= 0;

      v_descontar := LEAST(v_lote.cantidad_actual, v_restante);

      UPDATE public.lotes
      SET cantidad_actual = cantidad_actual - v_descontar
      WHERE id = v_lote.id;

      v_restante := v_restante - v_descontar;
    END LOOP;

    IF v_restante > 0 THEN
      RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente en lotes para "%" (disponible vigente: %, solicitado: %).',
        v_nombre, (p_cantidad - v_restante), p_cantidad;
    END IF;

    SELECT stock
    INTO v_nuevo_stock
    FROM public.productos
    WHERE id = p_producto_id;

    RETURN v_nuevo_stock;
  END IF;

  IF COALESCE(v_stock_actual, 0) < p_cantidad THEN
    RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
      v_nombre, COALESCE(v_stock_actual, 0), p_cantidad;
  END IF;

  UPDATE public.productos
  SET stock = stock - p_cantidad
  WHERE id = p_producto_id
    AND negocio_id = p_negocio_id
  RETURNING stock INTO v_nuevo_stock;

  RETURN v_nuevo_stock;
END;
$$;

REVOKE ALL ON FUNCTION public.descontar_stock_pos(uuid, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.descontar_stock_pos(uuid, uuid, int) TO authenticated;

CREATE OR REPLACE FUNCTION public.registrar_venta_pos_atomica(
  p_negocio_id uuid,
  p_metodo_pago text,
  p_items jsonb,
  p_cliente_nombre text DEFAULT 'Cliente POS',
  p_es_express boolean DEFAULT false,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_pedido_id uuid;
  v_numero_pedido bigint;
  v_total numeric(10,2) := 0;
  v_cliente text;
  v_metodo text;
  v_item jsonb;
  v_qty integer;
  v_sub numeric(10,2);
  v_req record;
  v_prod record;
  v_lote record;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_precio_unit numeric(10,2);
  v_subtotal_item numeric(10,2);
  v_existente record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para registrar una venta presencial.';
  END IF;

  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.negocios n
    WHERE n.id = p_negocio_id
      AND n.owner_id = auth.uid()
      AND n.activo = true
  ) THEN
    RAISE EXCEPTION 'No tienes permisos sobre este negocio o la cuenta se encuentra suspendida.';
  END IF;

  IF public.obtener_plan_negocio(p_negocio_id) NOT IN ('pro', 'enterprise') THEN
    RAISE EXCEPTION 'El módulo POS físico requiere Plan Pro o Enterprise.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'duplicado', true
      );
    END IF;
  END IF;

  v_cliente := COALESCE(NULLIF(btrim(COALESCE(p_cliente_nombre, '')), ''), 'Cliente POS');
  IF length(v_cliente) > 100 THEN
    RAISE EXCEPTION 'El nombre del cliente supera los 100 caracteres.';
  END IF;

  v_metodo := btrim(COALESCE(p_metodo_pago, ''));
  IF v_metodo = '' OR length(v_metodo) > 60 THEN
    RAISE EXCEPTION 'El método de pago es obligatorio (máx. 60 caracteres).';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'La venta debe contener una lista válida de productos.';
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'La venta debe contener entre 1 y 100 ítems.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item ->> 'producto_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Producto inválido en el detalle de venta.';
    END IF;

    IF COALESCE(v_item ->> 'cantidad', '') !~ '^[0-9]{1,4}$' THEN
      RAISE EXCEPTION 'Cantidad inválida en el detalle de venta.';
    END IF;
    v_qty := (v_item ->> 'cantidad')::integer;
    IF v_qty < 1 OR v_qty > 1000 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 1000.';
    END IF;

    IF p_es_express THEN
      BEGIN
        v_sub := round(COALESCE((v_item ->> 'subtotal')::numeric, -1), 2);
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Subtotal inválido en Venta Express.';
      END;
      IF v_sub < 0 OR v_sub > 999999.99 THEN
        RAISE EXCEPTION 'El subtotal de cada ítem debe ser mayor o igual a 0.';
      END IF;
    END IF;
  END LOOP;

  BEGIN
    INSERT INTO public.pedidos (
      negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
      direccion, metodo_pago, total, estado, idempotency_key, stock_descontado
    )
    VALUES (
      p_negocio_id, v_cliente, 'Presencial', 'Presencial',
      NULL, v_metodo, 0, 'entregado', p_idempotency_key, true
    )
    RETURNING id, numero_pedido INTO v_pedido_id, v_numero_pedido;
  EXCEPTION WHEN unique_violation THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'duplicado', true
      );
    END IF;
    RAISE;
  END;

  FOR v_req IN
    SELECT
      (elem ->> 'producto_id')::uuid AS prod_id,
      SUM((elem ->> 'cantidad')::integer)::integer AS cantidad_total,
      SUM(CASE WHEN p_es_express THEN round(COALESCE((elem ->> 'subtotal')::numeric, 0), 2) ELSE 0 END)::numeric(10,2) AS subtotal_total
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem ->> 'producto_id')::uuid
    ORDER BY (elem ->> 'producto_id')::uuid ASC
  LOOP
    SELECT pr.id, pr.nombre, pr.precio, pr.stock
    INTO v_prod
    FROM public.productos pr
    WHERE pr.id = v_req.prod_id
      AND pr.negocio_id = p_negocio_id
      AND pr.activo = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El producto solicitado no existe o está inactivo en este negocio.';
    END IF;

    IF COALESCE(v_prod.stock, 0) < v_req.cantidad_total THEN
      RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
        v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.lotes l
      WHERE l.producto_id = v_prod.id
        AND l.negocio_id = p_negocio_id
    ) INTO v_tiene_lotes;

    IF v_tiene_lotes THEN
      v_restante := v_req.cantidad_total;

      FOR v_lote IN
        SELECT l.id, l.cantidad_actual
        FROM public.lotes l
        WHERE l.producto_id = v_prod.id
          AND l.negocio_id = p_negocio_id
          AND l.cantidad_actual > 0
          AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
        ORDER BY l.fecha_vencimiento ASC NULLS LAST, l.fecha_ingreso ASC, l.id ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_restante <= 0;

        v_descontar := LEAST(v_lote.cantidad_actual, v_restante);

        UPDATE public.lotes
        SET cantidad_actual = cantidad_actual - v_descontar
        WHERE id = v_lote.id;

        v_restante := v_restante - v_descontar;
      END LOOP;

      IF v_restante > 0 THEN
        RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente para "%" (disponible vigente: %, solicitado: %).',
          v_prod.nombre, (v_req.cantidad_total - v_restante), v_req.cantidad_total;
      END IF;
    ELSE
      UPDATE public.productos
      SET stock = stock - v_req.cantidad_total
      WHERE id = v_prod.id
        AND negocio_id = p_negocio_id
        AND stock >= v_req.cantidad_total;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
          v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
      END IF;
    END IF;

    IF p_es_express THEN
      v_subtotal_item := round(v_req.subtotal_total, 2);
      v_precio_unit := round(v_subtotal_item / v_req.cantidad_total, 2);
    ELSE
      v_precio_unit := v_prod.precio;
      v_subtotal_item := round(v_prod.precio * v_req.cantidad_total, 2);
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_precio_unit, v_req.cantidad_total, v_subtotal_item
    );

    v_total := v_total + v_subtotal_item;
  END LOOP;

  UPDATE public.pedidos SET total = v_total WHERE id = v_pedido_id;

  RETURN jsonb_build_object(
    'id', v_pedido_id,
    'numero_pedido', v_numero_pedido,
    'total', v_total,
    'duplicado', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid) TO authenticated;

-- 4.6. Actualizar registrar_pedido_seguro: exigir comprobante aislado en <negocio_id>/pedidos/<uuid>.<ext>
CREATE OR REPLACE FUNCTION public.registrar_pedido_seguro(
  p_negocio_id uuid,
  p_nombre text,
  p_telefono text,
  p_tipo_entrega text,
  p_direccion text,
  p_metodo_pago text,
  p_comprobante_url text,
  p_items jsonb,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_pedido_id uuid;
  v_numero_pedido bigint;
  v_total numeric(10,2) := 0;
  v_item jsonb;
  v_req record;
  v_prod record;
  v_lote record;
  v_qty integer;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_nombre text;
  v_telefono text;
  v_direccion text;
  v_metodo_pago text;
  v_comp text;
  v_neg_prefix text;
  v_existente record;
  v_items_out jsonb := '[]'::jsonb;
  v_es_digital boolean := false;
  v_metodo_ok boolean := false;
  v_yape_num text;
  v_yape_qr text;
  v_plin_num text;
  v_bcp_cta text;
  v_bcp_cci text;
  v_bbva_cta text;
  v_bbva_cci text;
BEGIN
  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.negocios WHERE id = p_negocio_id AND activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'nombre', i.producto_nombre,
            'cantidad', i.cantidad,
            'precio_unitario', i.precio_unitario,
            'subtotal', i.subtotal
          ) ORDER BY i.producto_nombre, i.id)
          FROM public.pedido_items i
          WHERE i.pedido_id = v_existente.id
        ), '[]'::jsonb),
        'duplicado', true
      );
    END IF;
  END IF;

  v_nombre := btrim(COALESCE(p_nombre, ''));
  IF v_nombre = '' OR length(v_nombre) > 100 THEN
    RAISE EXCEPTION 'El nombre del cliente es obligatorio (máx. 100 caracteres).';
  END IF;

  v_telefono := btrim(COALESCE(p_telefono, ''));
  IF v_telefono = '' OR length(v_telefono) > 30 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (máx. 30 caracteres).';
  END IF;

  IF p_tipo_entrega IS NULL OR p_tipo_entrega NOT IN ('Delivery', 'Recojo en local', 'Consumo en local') THEN
    RAISE EXCEPTION 'Tipo de entrega no permitido.';
  END IF;

  v_direccion := NULLIF(btrim(COALESCE(p_direccion, '')), '');
  IF v_direccion IS NOT NULL AND length(v_direccion) > 300 THEN
    RAISE EXCEPTION 'La dirección supera el máximo permitido (300 caracteres).';
  END IF;
  IF p_tipo_entrega = 'Delivery' AND v_direccion IS NULL THEN
    RAISE EXCEPTION 'La dirección es obligatoria para Delivery.';
  END IF;

  v_metodo_pago := btrim(COALESCE(p_metodo_pago, ''));
  IF v_metodo_pago = '' OR length(v_metodo_pago) > 60 THEN
    RAISE EXCEPTION 'El método de pago es obligatorio (máx. 60 caracteres).';
  END IF;

  SELECT
    NULLIF(btrim(pg.pago_yape_numero), ''),
    NULLIF(btrim(pg.pago_yape_qr_url), ''),
    NULLIF(btrim(pg.pago_plin_numero), ''),
    NULLIF(btrim(pg.pago_banco_bcp_cuenta), ''),
    NULLIF(btrim(pg.pago_banco_bcp_cci), ''),
    NULLIF(btrim(pg.pago_banco_bbva_cuenta), ''),
    NULLIF(btrim(pg.pago_banco_bbva_cci), '')
  INTO v_yape_num, v_yape_qr, v_plin_num, v_bcp_cta, v_bcp_cci, v_bbva_cta, v_bbva_cci
  FROM public.negocios_pagos pg
  WHERE pg.negocio_id = p_negocio_id;

  IF v_metodo_pago = 'Contra entrega' THEN
    v_metodo_ok := true;
  ELSIF v_metodo_pago = 'Yape' THEN
    v_es_digital := true;
    v_metodo_ok := (v_yape_num IS NOT NULL OR v_yape_qr IS NOT NULL);
  ELSIF v_metodo_pago = 'Plin' THEN
    v_es_digital := true;
    v_metodo_ok := (v_plin_num IS NOT NULL);
  ELSIF v_metodo_pago = 'Transferencia BCP' THEN
    v_es_digital := true;
    v_metodo_ok := (v_bcp_cta IS NOT NULL OR v_bcp_cci IS NOT NULL);
  ELSIF v_metodo_pago = 'BBVA Continental' THEN
    v_es_digital := true;
    v_metodo_ok := (v_bbva_cta IS NOT NULL OR v_bbva_cci IS NOT NULL);
  END IF;

  IF NOT v_metodo_ok THEN
    RAISE EXCEPTION 'El método de pago elegido no está disponible en esta tienda.';
  END IF;

  v_comp := NULLIF(btrim(COALESCE(p_comprobante_url, '')), '');
  IF v_comp IS NOT NULL THEN
    IF position('..' in v_comp) > 0 OR length(v_comp) > 500 THEN
      RAISE EXCEPTION 'Comprobante inválido: ruta no permitida.';
    END IF;
    v_neg_prefix := lower(p_negocio_id::text);
    IF NOT (
      lower(v_comp) LIKE (v_neg_prefix || '/pedidos/%')
      AND v_comp ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$'
    ) THEN
      RAISE EXCEPTION 'Comprobante inválido: debe pertenecer al almacenamiento aislado de esta tienda.';
    END IF;
  END IF;
  IF v_es_digital AND v_comp IS NULL THEN
    RAISE EXCEPTION 'Adjunta el comprobante de pago para el método elegido.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'El pedido debe contener una lista válida de productos.';
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'El pedido debe contener entre 1 y 50 ítems.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item ->> 'producto_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Producto inválido en el pedido.';
    END IF;

    IF COALESCE(v_item ->> 'cantidad', '') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'La cantidad por producto debe ser un número entero entre 1 y 100.';
    END IF;
    v_qty := (v_item ->> 'cantidad')::integer;
    IF v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 100.';
    END IF;
  END LOOP;

  BEGIN
    INSERT INTO public.pedidos (
      negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
      direccion, metodo_pago, total, estado, comprobante_url, idempotency_key, stock_descontado
    )
    VALUES (
      p_negocio_id, v_nombre, v_telefono, p_tipo_entrega,
      v_direccion, v_metodo_pago, 0, 'pendiente', v_comp, p_idempotency_key, true
    )
    RETURNING id, numero_pedido INTO v_pedido_id, v_numero_pedido;
  EXCEPTION WHEN unique_violation THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'nombre', i.producto_nombre,
            'cantidad', i.cantidad,
            'precio_unitario', i.precio_unitario,
            'subtotal', i.subtotal
          ) ORDER BY i.producto_nombre, i.id)
          FROM public.pedido_items i
          WHERE i.pedido_id = v_existente.id
        ), '[]'::jsonb),
        'duplicado', true
      );
    END IF;
    RAISE;
  END;

  FOR v_req IN
    SELECT
      (elem ->> 'producto_id')::uuid AS prod_id,
      SUM((elem ->> 'cantidad')::integer)::integer AS cantidad_total
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem ->> 'producto_id')::uuid
    ORDER BY (elem ->> 'producto_id')::uuid ASC
  LOOP
    IF v_req.cantidad_total < 1 OR v_req.cantidad_total > 100 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 100.';
    END IF;

    SELECT pr.id, pr.nombre, pr.precio, pr.stock
    INTO v_prod
    FROM public.productos pr
    WHERE pr.id = v_req.prod_id
      AND pr.negocio_id = p_negocio_id
      AND pr.activo = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Producto inválido o no perteneciente a esta tienda.';
    END IF;

    IF COALESCE(v_prod.stock, 0) < v_req.cantidad_total THEN
      RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
        v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.lotes l
      WHERE l.producto_id = v_prod.id
        AND l.negocio_id = p_negocio_id
    ) INTO v_tiene_lotes;

    IF v_tiene_lotes THEN
      v_restante := v_req.cantidad_total;

      FOR v_lote IN
        SELECT l.id, l.cantidad_actual
        FROM public.lotes l
        WHERE l.producto_id = v_prod.id
          AND l.negocio_id = p_negocio_id
          AND l.cantidad_actual > 0
          AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
        ORDER BY l.fecha_vencimiento ASC NULLS LAST, l.fecha_ingreso ASC, l.id ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_restante <= 0;

        v_descontar := LEAST(v_lote.cantidad_actual, v_restante);

        UPDATE public.lotes
        SET cantidad_actual = cantidad_actual - v_descontar
        WHERE id = v_lote.id;

        v_restante := v_restante - v_descontar;
      END LOOP;

      IF v_restante > 0 THEN
        RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente para "%" (disponible vigente: %, solicitado: %).',
          v_prod.nombre, (v_req.cantidad_total - v_restante), v_req.cantidad_total;
      END IF;
    ELSE
      UPDATE public.productos
      SET stock = stock - v_req.cantidad_total
      WHERE id = v_prod.id
        AND negocio_id = p_negocio_id
        AND stock >= v_req.cantidad_total;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
          v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
      END IF;
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_prod.precio,
      v_req.cantidad_total, v_prod.precio * v_req.cantidad_total
    );

    v_items_out := v_items_out || jsonb_build_array(jsonb_build_object(
      'nombre', v_prod.nombre,
      'cantidad', v_req.cantidad_total,
      'precio_unitario', v_prod.precio,
      'subtotal', v_prod.precio * v_req.cantidad_total
    ));
    v_total := v_total + (v_prod.precio * v_req.cantidad_total);
  END LOOP;

  UPDATE public.pedidos SET total = v_total WHERE id = v_pedido_id;

  RETURN jsonb_build_object(
    'id', v_pedido_id,
    'numero_pedido', v_numero_pedido,
    'total', v_total,
    'items', v_items_out,
    'duplicado', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb, uuid) TO anon, authenticated;

COMMIT;
