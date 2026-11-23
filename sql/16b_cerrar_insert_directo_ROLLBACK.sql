-- ARCHIVO: sql/16b_cerrar_insert_directo_ROLLBACK.sql
-- =============================================================================
-- ROLLBACK DE sql/16b_cerrar_insert_directo.sql
-- =============================================================================
-- Recrea EXACTAMENTE las dos políticas tal como están en
-- sql/06_blindaje_multitenant_rls.sql (secciones 2.3 y 2.4).
-- Requiere que exista public.fn_pedido_es_de_negocio_activo(uuid) (creada en sql/06).
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "anon_insert_pedidos" ON public.pedidos;
CREATE POLICY "anon_insert_pedidos"
  ON public.pedidos
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    negocio_id IN (SELECT id FROM public.negocios WHERE activo = true)
  );

DROP POLICY IF EXISTS "anon_insert_pedido_items" ON public.pedido_items;
CREATE POLICY "anon_insert_pedido_items"
  ON public.pedido_items
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (public.fn_pedido_es_de_negocio_activo(pedido_id));

COMMIT;
