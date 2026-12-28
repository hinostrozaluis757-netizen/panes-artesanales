-- =============================================================================
-- ARCHIVO: sql/24_gastos_ingresos_diarios.sql
-- DESCRIPCIÓN: Control diario de gastos (egresos) e ingresos en pista / extras
--   para administración móvil del dueño de tienda, aislado por negocio_id y RLS.
--   Disponible para todos los planes (desde Plan Básico).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.movimientos_caja (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id uuid NOT NULL REFERENCES public.negocios(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('egreso', 'ingreso')),
  categoria text NOT NULL CHECK (length(btrim(categoria)) BETWEEN 2 AND 50),
  descripcion text NOT NULL CHECK (length(btrim(descripcion)) BETWEEN 1 AND 180),
  monto numeric(10,2) NOT NULL CHECK (monto > 0 AND monto <= 999999.99),
  metodo_pago text NOT NULL DEFAULT 'Efectivo' CHECK (metodo_pago IN ('Efectivo', 'Yape / Plin', 'Transferencia / Banco')),
  fecha_movimiento date NOT NULL DEFAULT (now() AT TIME ZONE 'America/Lima')::date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_movimientos_caja_negocio_fecha
  ON public.movimientos_caja (negocio_id, fecha_movimiento DESC, created_at DESC);

ALTER TABLE public.movimientos_caja ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.movimientos_caja FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.movimientos_caja TO authenticated;

DROP POLICY IF EXISTS "owner_select_movimientos_caja" ON public.movimientos_caja;
CREATE POLICY "owner_select_movimientos_caja"
  ON public.movimientos_caja FOR SELECT TO authenticated
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

DROP POLICY IF EXISTS "owner_insert_movimientos_caja" ON public.movimientos_caja;
CREATE POLICY "owner_insert_movimientos_caja"
  ON public.movimientos_caja FOR INSERT TO authenticated
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

DROP POLICY IF EXISTS "owner_update_movimientos_caja" ON public.movimientos_caja;
CREATE POLICY "owner_update_movimientos_caja"
  ON public.movimientos_caja FOR UPDATE TO authenticated
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true))
  WITH CHECK (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

DROP POLICY IF EXISTS "owner_delete_movimientos_caja" ON public.movimientos_caja;
CREATE POLICY "owner_delete_movimientos_caja"
  ON public.movimientos_caja FOR DELETE TO authenticated
  USING (negocio_id IN (SELECT id FROM public.negocios WHERE owner_id = (select auth.uid()) AND activo = true));

DROP POLICY IF EXISTS "superadmin_select_movimientos_caja" ON public.movimientos_caja;
CREATE POLICY "superadmin_select_movimientos_caja"
  ON public.movimientos_caja FOR SELECT TO authenticated
  USING (public.es_superadmin());
