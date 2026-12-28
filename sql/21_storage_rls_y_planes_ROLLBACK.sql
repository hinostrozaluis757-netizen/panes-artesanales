-- ARCHIVO: sql/21_storage_rls_y_planes_ROLLBACK.sql
-- =============================================================================
-- ROLLBACK DE sql/21_storage_rls_y_planes.sql
-- =============================================================================

BEGIN;

REVOKE ALL ON FUNCTION public.obtener_tienda_publica(text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.obtener_tienda_publica(text);

DROP TRIGGER IF EXISTS trg_validar_limite_productos_plan ON public.productos;
DROP FUNCTION IF EXISTS public.fn_validar_limite_productos_plan();

-- Restaurar política pública de lectura en negocios y productos
CREATE POLICY "anon_select_negocios_activos"
  ON public.negocios
  FOR SELECT
  TO anon, authenticated
  USING (activo = true);

DROP POLICY IF EXISTS "anon_select_productos_activos" ON public.productos;
CREATE POLICY "anon_select_productos_activos"
  ON public.productos
  FOR SELECT
  TO anon, authenticated
  USING (
    activo = true
    AND negocio_id IN (SELECT id FROM public.negocios WHERE activo = true)
  );

-- Restaurar políticas de dueño sin límites de plan
DROP POLICY IF EXISTS "owner_update_negocios" ON public.negocios;
CREATE POLICY "owner_update_negocios"
  ON public.negocios
  FOR UPDATE
  TO authenticated
  USING (owner_id = auth.uid() AND activo = true)
  WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "owner_select_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_insert_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_update_productos" ON public.productos;
DROP POLICY IF EXISTS "owner_delete_productos" ON public.productos;
CREATE POLICY "owner_manage_productos"
  ON public.productos
  FOR ALL
  TO authenticated
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true))
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true));

DROP POLICY IF EXISTS "owner_select_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_insert_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_update_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "owner_delete_pedidos" ON public.pedidos;
CREATE POLICY "owner_manage_pedidos"
  ON public.pedidos
  FOR ALL
  TO authenticated
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true))
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = auth.uid() AND activo = true));

DROP POLICY IF EXISTS "productos_public_select" ON storage.objects;
DROP POLICY IF EXISTS "productos_owner_insert" ON storage.objects;
DROP POLICY IF EXISTS "productos_owner_update" ON storage.objects;
DROP POLICY IF EXISTS "productos_owner_delete" ON storage.objects;
DROP POLICY IF EXISTS "productos_superadmin_all" ON storage.objects;
DROP POLICY IF EXISTS "comprobantes_anon_insert" ON storage.objects;
DROP POLICY IF EXISTS "comprobantes_owner_select" ON storage.objects;
DROP POLICY IF EXISTS "comprobantes_owner_delete" ON storage.objects;
DROP POLICY IF EXISTS "comprobantes_superadmin_all" ON storage.objects;

DROP FUNCTION IF EXISTS public.fn_colores_permitidos_por_plan(uuid, text, text);
DROP FUNCTION IF EXISTS public.obtener_plan_negocio(uuid);
DROP FUNCTION IF EXISTS public.fn_negocio_esta_activo(uuid);

COMMIT;
