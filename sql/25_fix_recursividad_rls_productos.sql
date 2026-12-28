-- =============================================================================
-- ARCHIVO: sql/25_fix_recursividad_rls_productos.sql
-- DESCRIPCIÓN: Corrige "infinite recursion detected in policy for relation productos"
--   al crear productos desde admin.html.
--
-- CAUSA RAÍZ:
--   La política owner_insert_productos (creada en sql/21) consultaba directamente
--   `SELECT count(*) FROM public.productos` dentro de su propio WITH CHECK,
--   disparando recursión infinita en PostgreSQL RLS.
--
-- SOLUCIÓN:
--   Mover el conteo de productos contra el límite del plan a una función
--   SECURITY DEFINER (`public.fn_producto_bajo_limite_plan`) con verificación de
--   propiedad y usarla dentro de `owner_insert_productos`.
--
-- IDEMPOTENTE: Sí. Ejecutar después de sql/21_storage_rls_y_planes.sql.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_producto_bajo_limite_plan(p_negocio_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
  v_total integer;
BEGIN
  IF p_negocio_id IS NULL THEN
    RETURN false;
  END IF;

  -- Evita sondeo directo por RPC sobre negocios ajenos
  IF NOT EXISTS (
    SELECT 1
    FROM public.negocios n
    WHERE n.id = p_negocio_id
      AND (n.owner_id = (SELECT auth.uid()) OR public.es_superadmin())
  ) THEN
    RETURN false;
  END IF;

  v_plan := public.obtener_plan_negocio(p_negocio_id);
  IF v_plan = 'enterprise' THEN
    RETURN true;
  END IF;

  SELECT count(*)::integer
  INTO v_total
  FROM public.productos pr
  WHERE pr.negocio_id = p_negocio_id;

  IF v_plan = 'basico' THEN
    RETURN v_total < 30;
  ELSIF v_plan = 'pro' THEN
    RETURN v_total < 300;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_producto_bajo_limite_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_producto_bajo_limite_plan(uuid) TO authenticated;

DROP POLICY IF EXISTS "owner_insert_productos" ON public.productos;
CREATE POLICY "owner_insert_productos"
  ON public.productos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    negocio_id IN (
      SELECT id
      FROM public.negocios
      WHERE owner_id = (SELECT auth.uid())
        AND activo = true
    )
    AND public.fn_producto_bajo_limite_plan(negocio_id)
  );

COMMIT;
