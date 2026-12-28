-- ARCHIVO: sql/19_reconstruccion_faltantes.sql
-- =============================================================================
-- FASE 1: RECONSTRUCCIÓN DE MIGRACIONES FALTANTES Y RESOLUCIÓN DE CONSTRAINTS
-- =============================================================================
-- Prerrequisitos: sql/01..12, sql/16, sql/16b, sql/17, sql/18 (idempotente).
-- Contenido:
--   1. Agrega columnas tiempo_estimado_min y aceptado_en a public.pedidos.
--   2. Amplía el CHECK de pedidos.estado para soportar 'aceptado' y 'en_camino'.
--   3. Elimina sobrecargas inseguras previas de obtener_mis_pedidos / cancelar_pedido
--      y las reconstruye exigiendo y filtrando estrictamente por p_negocio_id.
--   4. Resuelve el conflicto de negocios_hero_imagen_url_chk entre sql/10 y sql/12
--      aplicando de forma definitiva la regla del bucket negocios-media.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. COLUMNAS DE SEGUIMIENTO Y ESTADOS EN public.pedidos
-- =============================================================================
ALTER TABLE public.pedidos
  ADD COLUMN IF NOT EXISTS tiempo_estimado_min integer NULL;

ALTER TABLE public.pedidos
  ADD COLUMN IF NOT EXISTS aceptado_en timestamptz NULL;

DO $$
DECLARE
  r_con record;
BEGIN
  -- Limpiar cualquier CHECK previo sobre estado o tiempo_estimado_min
  FOR r_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.pedidos'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ~ '\mestado\M'
        OR pg_get_constraintdef(oid) ~ '\mtiempo_estimado_min\M'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.pedidos DROP CONSTRAINT IF EXISTS %I', r_con.conname);
  END LOOP;
END $$;

UPDATE public.pedidos
SET estado = lower(btrim(estado))
WHERE estado IS NOT NULL
  AND estado <> lower(btrim(estado));

ALTER TABLE public.pedidos
  ADD CONSTRAINT pedidos_estado_check
  CHECK (estado IN ('pendiente', 'aceptado', 'en_camino', 'pagado', 'entregado', 'cancelado'));

ALTER TABLE public.pedidos
  ADD CONSTRAINT pedidos_tiempo_estimado_min_chk
  CHECK (tiempo_estimado_min IS NULL OR (tiempo_estimado_min BETWEEN 1 AND 1440));

CREATE INDEX IF NOT EXISTS idx_pedidos_negocio_fecha
  ON public.pedidos (negocio_id, fecha DESC);

COMMENT ON COLUMN public.pedidos.tiempo_estimado_min IS
  'Minutos estimados de entrega/preparación asignados al aceptar el pedido.';

COMMENT ON COLUMN public.pedidos.aceptado_en IS
  'Marca temporal en que el negocio aceptó el pedido.';

-- =============================================================================
-- 2. RPC DE SEGUIMIENTO POR CLIENTE: public.obtener_mis_pedidos
-- =============================================================================
-- Elimina cualquier firma previa (incluidas variantes sin p_negocio_id)
DO $$
DECLARE
  r_proc record;
BEGIN
  FOR r_proc IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('obtener_mis_pedidos', 'cancelar_pedido')
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s', r_proc.sig);
  END LOOP;
END $$;

CREATE FUNCTION public.obtener_mis_pedidos(
  telefono_input text,
  p_negocio_id uuid
)
RETURNS TABLE (
  id uuid,
  numero_pedido bigint,
  fecha timestamptz,
  total numeric,
  estado text,
  tiempo_estimado_min integer,
  aceptado_en timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tel text;
BEGIN
  IF p_negocio_id IS NULL THEN
    RAISE EXCEPTION 'Debe indicar el identificador de la tienda.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.negocios n
    WHERE n.id = p_negocio_id AND n.activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  v_tel := regexp_replace(
    regexp_replace(btrim(COALESCE(telefono_input, '')), '[\s\-()]', '', 'g'),
    '^\+?51(?=[0-9]{9}$)',
    ''
  );

  IF v_tel = '' OR length(v_tel) < 6 OR length(v_tel) > 30 OR lower(v_tel) = 'presencial' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.numero_pedido,
    p.fecha,
    p.total,
    p.estado,
    p.tiempo_estimado_min,
    p.aceptado_en
  FROM public.pedidos p
  WHERE p.negocio_id = p_negocio_id
    AND p.tipo_entrega <> 'Presencial'
    AND regexp_replace(
      regexp_replace(btrim(COALESCE(p.cliente_telefono, '')), '[\s\-()]', '', 'g'),
      '^\+?51(?=[0-9]{9}$)',
      ''
    ) = v_tel
  ORDER BY p.fecha DESC
  LIMIT 10;
END;
$$;

REVOKE ALL ON FUNCTION public.obtener_mis_pedidos(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_mis_pedidos(text, uuid) TO anon, authenticated;

-- =============================================================================
-- 3. RPC DE CANCELACIÓN POR CLIENTE: public.cancelar_pedido
-- =============================================================================
CREATE FUNCTION public.cancelar_pedido(
  p_id uuid,
  p_telefono text,
  p_negocio_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tel text;
BEGIN
  IF p_id IS NULL OR p_negocio_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.negocios n
    WHERE n.id = p_negocio_id AND n.activo = true
  ) THEN
    RETURN false;
  END IF;

  v_tel := regexp_replace(
    regexp_replace(btrim(COALESCE(p_telefono, '')), '[\s\-()]', '', 'g'),
    '^\+?51(?=[0-9]{9}$)',
    ''
  );

  IF v_tel = '' OR length(v_tel) < 6 OR length(v_tel) > 30 OR lower(v_tel) = 'presencial' THEN
    RETURN false;
  END IF;

  UPDATE public.pedidos p
  SET estado = 'cancelado'
  WHERE p.id = p_id
    AND p.negocio_id = p_negocio_id
    AND p.estado = 'pendiente'
    AND p.tipo_entrega <> 'Presencial'
    AND regexp_replace(
      regexp_replace(btrim(COALESCE(p.cliente_telefono, '')), '[\s\-()]', '', 'g'),
      '^\+?51(?=[0-9]{9}$)',
      ''
    ) = v_tel;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.cancelar_pedido(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancelar_pedido(uuid, text, uuid) TO anon, authenticated;

-- =============================================================================
-- 4. RESOLUCIÓN DEFINITIVA DEL CONFLICTO negocios_hero_imagen_url_chk (sql/10 vs sql/12)
-- =============================================================================
-- Normalizar cualquier URL externa legada fuera de negocios-media (que la tienda ya ignora)
UPDATE public.negocios
SET hero_imagen_url = NULL
WHERE hero_imagen_url IS NOT NULL
  AND hero_imagen_url !~ '^https://cqoqabnuzjxozxmcvjnl\.supabase\.co/storage/v1/object/public/negocios-media/[0-9a-fA-F-]{36}/portada-[0-9]+\.(webp|jpg|jpeg|png)$';

ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_hero_imagen_url_chk;

ALTER TABLE public.negocios
  ADD CONSTRAINT negocios_hero_imagen_url_chk
  CHECK (
    hero_imagen_url IS NULL
    OR hero_imagen_url ~ '^https://cqoqabnuzjxozxmcvjnl\.supabase\.co/storage/v1/object/public/negocios-media/[0-9a-fA-F-]{36}/portada-[0-9]+\.(webp|jpg|jpeg|png)$'
  );

COMMIT;
