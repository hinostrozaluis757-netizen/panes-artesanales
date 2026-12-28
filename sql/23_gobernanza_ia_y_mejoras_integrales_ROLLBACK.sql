-- =============================================================================
-- ARCHIVO: sql/23_gobernanza_ia_y_mejoras_integrales_ROLLBACK.sql
-- DESCRIPCIÓN: Revierte restricciones de autoedición y elimina RPCs/columnas de sql/23
--   solo si fuese necesario restaurar el estado previo.
-- =============================================================================

ALTER POLICY "owner_update_negocios" ON public.negocios
  USING (owner_id = (select auth.uid()) AND activo = true)
  WITH CHECK (
    owner_id = (select auth.uid())
    AND public.fn_colores_permitidos_por_plan(id, color_primario, color_secundario)
  );

ALTER POLICY "owner_insert_pagos" ON public.negocios_pagos
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

ALTER POLICY "owner_update_pagos" ON public.negocios_pagos
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true))
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

ALTER TABLE public.productos
  DROP COLUMN IF EXISTS presentacion,
  DROP COLUMN IF EXISTS precio_anterior,
  DROP COLUMN IF EXISTS etiqueta_destacada;

ALTER TABLE public.negocios
  DROP COLUMN IF EXISTS email_contacto;
