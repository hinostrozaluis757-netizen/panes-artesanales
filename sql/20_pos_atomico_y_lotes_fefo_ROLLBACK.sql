-- ARCHIVO: sql/20_pos_atomico_y_lotes_fefo_ROLLBACK.sql
-- =============================================================================
-- ROLLBACK DE sql/20_pos_atomico_y_lotes_fefo.sql
-- =============================================================================

BEGIN;

REVOKE ALL ON FUNCTION public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid);

DROP TRIGGER IF EXISTS trg_preservar_stock_primer_lote ON public.lotes;
DROP FUNCTION IF EXISTS public.fn_preservar_stock_primer_lote();

ALTER TABLE public.pedidos
  ALTER COLUMN stock_descontado SET DEFAULT true;

COMMIT;
