-- =============================================================================
-- ARCHIVO: sql/25_fix_recursividad_rls_productos_ROLLBACK.sql
-- DESCRIPCIÓN: Revierte sql/25_fix_recursividad_rls_productos.sql.
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "owner_insert_productos" ON public.productos;
CREATE POLICY "owner_insert_productos"
  ON public.productos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true)
  );

DROP FUNCTION IF EXISTS public.fn_producto_bajo_limite_plan(uuid);

COMMIT;
