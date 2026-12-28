-- =============================================================================
-- ARCHIVO: sql/22_hardening_maps_ROLLBACK.sql
-- DESCRIPCIÓN: Revierte las restricciones agregadas por sql/22_hardening_maps.sql.
-- =============================================================================

BEGIN;

ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_google_maps_url_chk;

ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_direccion_len_chk;

COMMIT;
