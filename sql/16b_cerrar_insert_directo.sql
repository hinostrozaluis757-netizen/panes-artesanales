-- ARCHIVO: sql/16b_cerrar_insert_directo.sql
-- =============================================================================
-- CIERRE DEL INSERT DIRECTO DE anon EN pedidos Y pedido_items
-- =============================================================================
-- ⚠️ EJECUTAR SOLO DESPUÉS de:
--     1) haber ejecutado sql/16_checkout_rpc.sql, y
--     2) haber PUBLICADO el front (js/script.js que usa solo la RPC y js/sw.js nuevo), y
--     3) confirmar al menos un pedido real de prueba creado por la RPC.
-- Si se ejecuta antes, el front viejo (que inserta directo en pedidos) dejará de
-- poder registrar pedidos.
--
-- Qué NO se rompe:
--  * La RPC registrar_pedido_seguro es SECURITY DEFINER: no depende de estas políticas.
--  * El POS / Venta Rápida del dueño inserta con las políticas owner_manage_pedidos
--    y owner_manage_pedido_items (no se tocan).
-- =============================================================================

-- 0. DIAGNÓSTICO PREVIO (solo lectura): políticas de INSERT que aplican a anon hoy
-- SELECT tablename, policyname, cmd, roles, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('pedidos', 'pedido_items')
--   AND cmd IN ('INSERT', 'ALL')
-- ORDER BY tablename, policyname;

BEGIN;

DROP POLICY IF EXISTS "anon_insert_pedidos" ON public.pedidos;
DROP POLICY IF EXISTS "anon_insert_pedido_items" ON public.pedido_items;

COMMIT;

-- VERIFICACIÓN POSTERIOR (debe listar solo políticas del dueño, ninguna para anon):
-- SELECT tablename, policyname, cmd, roles
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('pedidos', 'pedido_items')
--   AND cmd IN ('INSERT', 'ALL');
