-- ARCHIVO: sql/19_reconstruccion_faltantes_ROLLBACK.sql
-- =============================================================================
-- ROLLBACK DE sql/19_reconstruccion_faltantes.sql
-- =============================================================================
-- Revierte las RPCs obtener_mis_pedidos / cancelar_pedido, los constraints de
-- estado/tiempo_estimado_min y restaura el CHECK negocios_hero_imagen_url_chk
-- previo de sql/10. Las columnas tiempo_estimado_min y aceptado_en se conservan
-- si deseas evitar pérdida de datos; descomenta los DROP COLUMN si requieres borrarlas.
-- =============================================================================

BEGIN;

REVOKE ALL ON FUNCTION public.obtener_mis_pedidos(text, uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.obtener_mis_pedidos(text, uuid);

REVOKE ALL ON FUNCTION public.cancelar_pedido(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.cancelar_pedido(uuid, text, uuid);

DROP INDEX IF EXISTS public.idx_pedidos_negocio_fecha;

ALTER TABLE public.pedidos DROP CONSTRAINT IF EXISTS pedidos_tiempo_estimado_min_chk;
ALTER TABLE public.pedidos DROP CONSTRAINT IF EXISTS pedidos_estado_check;
ALTER TABLE public.pedidos
  ADD CONSTRAINT pedidos_estado_check
  CHECK (estado IN ('pendiente', 'pagado', 'cancelado', 'entregado'))
  NOT VALID;

-- ALTER TABLE public.pedidos DROP COLUMN IF EXISTS tiempo_estimado_min;
-- ALTER TABLE public.pedidos DROP COLUMN IF EXISTS aceptado_en;

ALTER TABLE public.negocios DROP CONSTRAINT IF EXISTS negocios_hero_imagen_url_chk;
ALTER TABLE public.negocios
  ADD CONSTRAINT negocios_hero_imagen_url_chk
  CHECK (hero_imagen_url IS NULL OR (hero_imagen_url ~* '^https://' AND length(hero_imagen_url) <= 500))
  NOT VALID;

COMMIT;
