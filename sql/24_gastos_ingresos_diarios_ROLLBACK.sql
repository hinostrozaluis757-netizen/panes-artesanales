-- =============================================================================
-- ARCHIVO: sql/24_gastos_ingresos_diarios_ROLLBACK.sql
-- DESCRIPCIÓN: Revierte la tabla public.movimientos_caja si fuese necesario.
-- =============================================================================

DROP TABLE IF EXISTS public.movimientos_caja CASCADE;
