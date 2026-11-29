-- ARCHIVO: sql/18_reintegrar_stock_cancelacion.sql
-- =============================================================================
-- DEVOLUCIÓN AUTOMÁTICA DE STOCK AL CANCELAR PEDIDOS + BLOQUEO DE REACTIVACIÓN
-- =============================================================================
-- PRERREQUISITOS:
--   * sql/03_modulo_lotes.sql (tabla public.lotes y trg_sincronizar_stock_producto)
--   * sql/11_metodos_pago_negocios.sql (tabla public.negocios_pagos)
--   * sql/16_checkout_rpc.sql (pedidos.idempotency_key)
--   * sql/17_stock_checkout_online.sql (descuento FEFO/FIFO en registrar_pedido_seguro)
--
-- COMPORTAMIENTO:
--   1. Agrega public.pedidos.stock_descontado BOOLEAN NOT NULL DEFAULT true.
--      En su creación inicial marca en false los pedidos no presenciales previos
--      y los pedidos ya cancelados para no inflar inventario histórico.
--   2. Garantiza que registrar_pedido_seguro inserte explícitamente stock_descontado = true.
--   3. Crea el trigger AFTER UPDATE OF estado ON public.pedidos (SECURITY DEFINER):
--      a) Al pasar a 'cancelado' con stock_descontado = true, marca stock_descontado = false
--         y reintegra las cantidades a public.lotes (o a productos.stock si no usa lotes).
--      b) Impide reactivar un pedido que ya estaba en estado 'cancelado'.
-- =============================================================================

BEGIN;

-- 1. Verificación de prerrequisitos
DO $$
BEGIN
  IF to_regclass('public.lotes') IS NULL THEN
    RAISE EXCEPTION 'Falta ejecutar sql/03_modulo_lotes.sql (tabla public.lotes inexistente).';
  END IF;

  IF to_regclass('public.negocios_pagos') IS NULL THEN
    RAISE EXCEPTION 'Falta ejecutar sql/11_metodos_pago_negocios.sql (tabla public.negocios_pagos inexistente).';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pedidos'
      AND column_name = 'idempotency_key'
  ) THEN
    RAISE EXCEPTION 'Falta ejecutar sql/16_checkout_rpc.sql (columna pedidos.idempotency_key inexistente).';
  END IF;
END $$;

-- 2. Columna public.pedidos.stock_descontado y normalización de histórico previo
DO $$
DECLARE
  v_col_existia boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pedidos'
      AND column_name = 'stock_descontado'
  ) INTO v_col_existia;

  IF NOT v_col_existia THEN
    ALTER TABLE public.pedidos
      ADD COLUMN stock_descontado boolean NOT NULL DEFAULT true;

    -- Los pedidos online previos a sql/17 no descontaron inventario; marcarlos en false
    -- evita inflar stock si se cancelan en el futuro.
    UPDATE public.pedidos
    SET stock_descontado = false
    WHERE tipo_entrega <> 'Presencial'
       OR estado = 'cancelado';
  END IF;
END $$;

COMMENT ON COLUMN public.pedidos.stock_descontado IS
  'Indica si el pedido mantiene stock descontado pendiente de eventual reintegro por cancelación.';

-- 3. Asegurar que registrar_pedido_seguro marque stock_descontado = true explícitamente
CREATE OR REPLACE FUNCTION public.registrar_pedido_seguro(
  p_negocio_id uuid,
  p_nombre text,
  p_telefono text,
  p_tipo_entrega text,
  p_direccion text,
  p_metodo_pago text,
  p_comprobante_url text,
  p_items jsonb,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pedido_id uuid;
  v_numero_pedido bigint;
  v_total numeric(10,2) := 0;
  v_item jsonb;
  v_req record;
  v_prod record;
  v_lote record;
  v_qty integer;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_nombre text;
  v_telefono text;
  v_direccion text;
  v_metodo_pago text;
  v_comp text;
  v_existente record;
  v_items_out jsonb := '[]'::jsonb;
  v_es_digital boolean := false;
  v_metodo_ok boolean := false;
  v_yape_num text;
  v_yape_qr text;
  v_plin_num text;
  v_bcp_cta text;
  v_bcp_cci text;
  v_bbva_cta text;
  v_bbva_cci text;
BEGIN
  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.negocios WHERE id = p_negocio_id AND activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'nombre', i.producto_nombre,
            'cantidad', i.cantidad,
            'precio_unitario', i.precio_unitario,
            'subtotal', i.subtotal
          ) ORDER BY i.producto_nombre, i.id)
          FROM public.pedido_items i
          WHERE i.pedido_id = v_existente.id
        ), '[]'::jsonb),
        'duplicado', true
      );
    END IF;
  END IF;

  v_nombre := btrim(COALESCE(p_nombre, ''));
  IF v_nombre = '' OR length(v_nombre) > 100 THEN
    RAISE EXCEPTION 'El nombre del cliente es obligatorio (máx. 100 caracteres).';
  END IF;

  v_telefono := btrim(COALESCE(p_telefono, ''));
  IF v_telefono = '' OR length(v_telefono) > 30 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (máx. 30 caracteres).';
  END IF;

  IF p_tipo_entrega IS NULL OR p_tipo_entrega NOT IN ('Delivery', 'Recojo en local', 'Consumo en local') THEN
    RAISE EXCEPTION 'Tipo de entrega no permitido.';
  END IF;

  v_direccion := NULLIF(btrim(COALESCE(p_direccion, '')), '');
  IF v_direccion IS NOT NULL AND length(v_direccion) > 300 THEN
    RAISE EXCEPTION 'La dirección supera el máximo permitido (300 caracteres).';
  END IF;
  IF p_tipo_entrega = 'Delivery' AND v_direccion IS NULL THEN
    RAISE EXCEPTION 'La dirección es obligatoria para Delivery.';
  END IF;

  v_metodo_pago := btrim(COALESCE(p_metodo_pago, ''));
  IF v_metodo_pago = '' OR length(v_metodo_pago) > 60 THEN
    RAISE EXCEPTION 'El método de pago es obligatorio (máx. 60 caracteres).';
  END IF;

  SELECT
    NULLIF(btrim(pg.pago_yape_numero), ''),
    NULLIF(btrim(pg.pago_yape_qr_url), ''),
    NULLIF(btrim(pg.pago_plin_numero), ''),
    NULLIF(btrim(pg.pago_banco_bcp_cuenta), ''),
    NULLIF(btrim(pg.pago_banco_bcp_cci), ''),
    NULLIF(btrim(pg.pago_banco_bbva_cuenta), ''),
    NULLIF(btrim(pg.pago_banco_bbva_cci), '')
  INTO v_yape_num, v_yape_qr, v_plin_num, v_bcp_cta, v_bcp_cci, v_bbva_cta, v_bbva_cci
  FROM public.negocios_pagos pg
  WHERE pg.negocio_id = p_negocio_id;

  IF v_metodo_pago = 'Contra entrega' THEN
    v_metodo_ok := true;
  ELSIF v_metodo_pago = 'Yape' THEN
    v_es_digital := true;
    v_metodo_ok := (v_yape_num IS NOT NULL OR v_yape_qr IS NOT NULL);
  ELSIF v_metodo_pago = 'Plin' THEN
    v_es_digital := true;
    v_metodo_ok := (v_plin_num IS NOT NULL);
  ELSIF v_metodo_pago = 'Transferencia BCP' THEN
    v_es_digital := true;
    v_metodo_ok := (v_bcp_cta IS NOT NULL OR v_bcp_cci IS NOT NULL);
  ELSIF v_metodo_pago = 'BBVA Continental' THEN
    v_es_digital := true;
    v_metodo_ok := (v_bbva_cta IS NOT NULL OR v_bbva_cci IS NOT NULL);
  END IF;

  IF NOT v_metodo_ok THEN
    RAISE EXCEPTION 'El método de pago elegido no está disponible en esta tienda.';
  END IF;

  v_comp := NULLIF(btrim(COALESCE(p_comprobante_url, '')), '');
  IF v_comp IS NOT NULL THEN
    IF position('..' in v_comp) > 0 OR length(v_comp) > 500 THEN
      RAISE EXCEPTION 'Comprobante inválido: ruta no permitida.';
    END IF;
    IF NOT (
      v_comp ~ '^pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$'
      OR v_comp ~ '^https://cqoqabnuzjxozxmcvjnl\.supabase\.co/storage/v1/object/(public|sign|authenticated)/comprobantes/pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$'
    ) THEN
      RAISE EXCEPTION 'Comprobante inválido: debe ser una imagen subida al almacenamiento de esta tienda.';
    END IF;
  END IF;
  IF v_es_digital AND v_comp IS NULL THEN
    RAISE EXCEPTION 'Adjunta el comprobante de pago para el método elegido.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'El pedido debe contener una lista válida de productos.';
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'El pedido debe contener entre 1 y 50 ítems.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item ->> 'producto_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Producto inválido en el pedido.';
    END IF;

    IF COALESCE(v_item ->> 'cantidad', '') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'La cantidad por producto debe ser un número entero entre 1 y 100.';
    END IF;
    v_qty := (v_item ->> 'cantidad')::integer;
    IF v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 100.';
    END IF;
  END LOOP;

  BEGIN
    INSERT INTO public.pedidos (
      negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
      direccion, metodo_pago, total, estado, comprobante_url, idempotency_key, stock_descontado
    )
    VALUES (
      p_negocio_id, v_nombre, v_telefono, p_tipo_entrega,
      v_direccion, v_metodo_pago, 0, 'pendiente', v_comp, p_idempotency_key, true
    )
    RETURNING id, numero_pedido INTO v_pedido_id, v_numero_pedido;
  EXCEPTION WHEN unique_violation THEN
    SELECT p.id, p.numero_pedido, p.total
    INTO v_existente
    FROM public.pedidos p
    WHERE p.negocio_id = p_negocio_id
      AND p.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_existente.id,
        'numero_pedido', v_existente.numero_pedido,
        'total', v_existente.total,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'nombre', i.producto_nombre,
            'cantidad', i.cantidad,
            'precio_unitario', i.precio_unitario,
            'subtotal', i.subtotal
          ) ORDER BY i.producto_nombre, i.id)
          FROM public.pedido_items i
          WHERE i.pedido_id = v_existente.id
        ), '[]'::jsonb),
        'duplicado', true
      );
    END IF;
    RAISE;
  END;

  FOR v_req IN
    SELECT
      (elem ->> 'producto_id')::uuid AS prod_id,
      SUM((elem ->> 'cantidad')::integer)::integer AS cantidad_total
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem ->> 'producto_id')::uuid
    ORDER BY (elem ->> 'producto_id')::uuid ASC
  LOOP
    IF v_req.cantidad_total < 1 OR v_req.cantidad_total > 100 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 100.';
    END IF;

    SELECT pr.id, pr.nombre, pr.precio, pr.stock
    INTO v_prod
    FROM public.productos pr
    WHERE pr.id = v_req.prod_id
      AND pr.negocio_id = p_negocio_id
      AND pr.activo = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Producto inválido o no perteneciente a esta tienda.';
    END IF;

    IF COALESCE(v_prod.stock, 0) < v_req.cantidad_total THEN
      RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
        v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.lotes l
      WHERE l.producto_id = v_prod.id
        AND l.negocio_id = p_negocio_id
    ) INTO v_tiene_lotes;

    IF v_tiene_lotes THEN
      v_restante := v_req.cantidad_total;

      FOR v_lote IN
        SELECT l.id, l.cantidad_actual
        FROM public.lotes l
        WHERE l.producto_id = v_prod.id
          AND l.negocio_id = p_negocio_id
          AND l.cantidad_actual > 0
        ORDER BY l.fecha_vencimiento ASC NULLS LAST, l.fecha_ingreso ASC, l.id ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_restante <= 0;

        v_descontar := LEAST(v_lote.cantidad_actual, v_restante);

        UPDATE public.lotes
        SET cantidad_actual = cantidad_actual - v_descontar
        WHERE id = v_lote.id;

        v_restante := v_restante - v_descontar;
      END LOOP;

      IF v_restante > 0 THEN
        RAISE EXCEPTION 'Stock insuficiente en lotes para "%" (disponible: %, solicitado: %).',
          v_prod.nombre, (v_req.cantidad_total - v_restante), v_req.cantidad_total;
      END IF;
    ELSE
      UPDATE public.productos
      SET stock = stock - v_req.cantidad_total
      WHERE id = v_prod.id
        AND negocio_id = p_negocio_id
        AND stock >= v_req.cantidad_total;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
          v_prod.nombre, COALESCE(v_prod.stock, 0), v_req.cantidad_total;
      END IF;
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_prod.precio,
      v_req.cantidad_total, v_prod.precio * v_req.cantidad_total
    );

    v_items_out := v_items_out || jsonb_build_array(jsonb_build_object(
      'nombre', v_prod.nombre,
      'cantidad', v_req.cantidad_total,
      'precio_unitario', v_prod.precio,
      'subtotal', v_prod.precio * v_req.cantidad_total
    ));
    v_total := v_total + (v_prod.precio * v_req.cantidad_total);
  END LOOP;

  UPDATE public.pedidos SET total = v_total WHERE id = v_pedido_id;

  RETURN jsonb_build_object(
    'id', v_pedido_id,
    'numero_pedido', v_numero_pedido,
    'total', v_total,
    'items', v_items_out,
    'duplicado', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb, uuid) TO anon, authenticated;

-- 4. Función y trigger AFTER UPDATE OF estado para reintegro atómico de stock al cancelar
DROP TRIGGER IF EXISTS trg_reintegrar_stock_cancelacion ON public.pedidos;
DROP FUNCTION IF EXISTS public.fn_reintegrar_stock_cancelacion();

CREATE OR REPLACE FUNCTION public.fn_reintegrar_stock_cancelacion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item record;
  v_prod_id uuid;
  v_prod_found uuid;
  v_tiene_lotes boolean;
  v_lote_id uuid;
BEGIN
  -- Impedir reactivar un pedido ya cancelado para evitar inconsistencias de stock
  IF OLD.estado = 'cancelado' AND NEW.estado IS DISTINCT FROM 'cancelado' THEN
    RAISE EXCEPTION 'No se puede reactivar un pedido ya cancelado. Registra un nuevo pedido.';
  END IF;

  -- Reintegrar solo en la transición hacia 'cancelado' cuando el pedido tenga stock_descontado = true
  IF OLD.estado IS DISTINCT FROM 'cancelado'
     AND NEW.estado = 'cancelado'
     AND NEW.stock_descontado = true THEN

    -- Marcar stock_descontado = false atómicamente antes de devolver unidades (idempotente)
    UPDATE public.pedidos
    SET stock_descontado = false
    WHERE id = NEW.id
      AND stock_descontado = true;

    IF NOT FOUND THEN
      RETURN NEW;
    END IF;

    -- Agrupar y ordenar por producto_id para evitar deadlocks bajo concurrencia
    FOR v_item IN
      SELECT
        btrim(pi.producto_id) AS prod_id_txt,
        SUM(pi.cantidad)::integer AS cantidad_total
      FROM public.pedido_items pi
      WHERE pi.pedido_id = NEW.id
        AND pi.cantidad > 0
      GROUP BY btrim(pi.producto_id)
      ORDER BY btrim(pi.producto_id) ASC
    LOOP
      IF v_item.prod_id_txt IS NULL
         OR v_item.prod_id_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        CONTINUE;
      END IF;

      v_prod_id := v_item.prod_id_txt::uuid;

      -- Bloqueo exclusivo del producto dentro del mismo negocio (aislamiento multi-tenant)
      SELECT pr.id
      INTO v_prod_found
      FROM public.productos pr
      WHERE pr.id = v_prod_id
        AND pr.negocio_id = NEW.negocio_id
      FOR UPDATE;

      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM public.lotes l
        WHERE l.producto_id = v_prod_id
          AND l.negocio_id = NEW.negocio_id
      ) INTO v_tiene_lotes;

      IF v_tiene_lotes THEN
        -- Reintegrar preferentemente al lote activo de vencimiento más lejano / más reciente;
        -- si todos quedaron en 0 tras la venta, usar el lote más reciente / de vencimiento más lejano.
        SELECT l.id
        INTO v_lote_id
        FROM public.lotes l
        WHERE l.producto_id = v_prod_id
          AND l.negocio_id = NEW.negocio_id
        ORDER BY
          (l.cantidad_actual > 0) DESC,
          l.fecha_vencimiento DESC NULLS FIRST,
          l.fecha_ingreso DESC,
          l.id DESC
        LIMIT 1
        FOR UPDATE;

        IF v_lote_id IS NOT NULL THEN
          UPDATE public.lotes
          SET cantidad_actual = cantidad_actual + v_item.cantidad_total
          WHERE id = v_lote_id;
          -- trg_sincronizar_stock_producto recalcula public.productos.stock automáticamente
        END IF;
      ELSE
        -- Respaldo si el producto no maneja registros en public.lotes
        UPDATE public.productos
        SET stock = stock + v_item.cantidad_total
        WHERE id = v_prod_id
          AND negocio_id = NEW.negocio_id;
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_reintegrar_stock_cancelacion() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_reintegrar_stock_cancelacion
  AFTER UPDATE OF estado
  ON public.pedidos
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_reintegrar_stock_cancelacion();

COMMIT;

-- =============================================================================
-- VERIFICACIONES POST-EJECUCIÓN (SOLO LECTURA, COMENTADAS)
-- =============================================================================
-- 1) Verificar columna stock_descontado:
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'pedidos' AND column_name = 'stock_descontado';
--
-- 2) Verificar trigger activo en public.pedidos:
-- SELECT tgname, tgenabled FROM pg_trigger
-- WHERE tgrelid = 'public.pedidos'::regclass AND NOT tgisinternal;
