-- ARCHIVO: sql/20_pos_atomico_y_lotes_fefo.sql
-- =============================================================================
-- FASE 2: POS ATÓMICO TRANSACCIONAL, EXCLUSIÓN DE LOTES VENCIDOS Y STOCK PREVIO
-- =============================================================================
-- Prerrequisitos: sql/03_modulo_lotes.sql, sql/11_metodos_pago_negocios.sql,
--                 sql/16_checkout_rpc.sql, sql/18_reintegrar_stock_cancelacion.sql.
-- Contenido:
--   1. Corrige fn_sincronizar_stock_producto y agrega trigger BEFORE INSERT en
--      public.lotes para preservar stock previo sin lote al crear el primer lote.
--   2. Ajusta default e historial de public.pedidos.stock_descontado.
--   3. Excluye lotes vencidos (fecha_vencimiento < hoy Lima) en descontar_stock_pos
--      y registrar_pedido_seguro; prioriza lotes vigentes al reintegrar cancelación.
--   4. Crea public.registrar_venta_pos_atomica para POS Físico y Venta Rápida.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PRESERVACIÓN DE STOCK PREVIO SIN LOTE AL CREAR EL PRIMER LOTE + TRIGGER SYNC
-- =============================================================================
DROP TRIGGER IF EXISTS trg_preservar_stock_primer_lote ON public.lotes;
DROP FUNCTION IF EXISTS public.fn_preservar_stock_primer_lote();

CREATE OR REPLACE FUNCTION public.fn_preservar_stock_primer_lote()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prod record;
BEGIN
  -- Evita recursión cuando este mismo trigger inserta el lote de respaldo inicial
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF NEW.producto_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Bloquear producto para serializar contra ventas o altas simultáneas
  SELECT id, negocio_id, stock, precio
  INTO v_prod
  FROM public.productos
  WHERE id = NEW.producto_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Si el producto tenía stock manual/previo sin lotes y aún no tiene ningún lote,
  -- migrar ese saldo a un lote base antes de insertar el nuevo lote.
  IF COALESCE(v_prod.stock, 0) > 0 AND NOT EXISTS (
    SELECT 1
    FROM public.lotes l
    WHERE l.producto_id = NEW.producto_id
  ) THEN
    INSERT INTO public.lotes (
      negocio_id,
      producto_id,
      codigo_lote,
      cantidad_inicial,
      cantidad_actual,
      costo_unitario,
      precio_venta,
      fecha_vencimiento,
      fecha_ingreso
    )
    VALUES (
      COALESCE(NEW.negocio_id, v_prod.negocio_id),
      NEW.producto_id,
      'Stock previo sin lote',
      v_prod.stock,
      v_prod.stock,
      0,
      v_prod.precio,
      NULL,
      now() - interval '1 millisecond'
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_preservar_stock_primer_lote() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_preservar_stock_primer_lote
  BEFORE INSERT
  ON public.lotes
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_preservar_stock_primer_lote();

-- Reemplazar fn_sincronizar_stock_producto manteniendo comportamiento seguro ante recursión
CREATE OR REPLACE FUNCTION public.fn_sincronizar_stock_producto()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_producto_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_producto_id := OLD.producto_id;
  ELSE
    v_producto_id := NEW.producto_id;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.producto_id IS DISTINCT FROM NEW.producto_id THEN
    UPDATE public.productos
    SET stock = COALESCE((
      SELECT SUM(l.cantidad_actual)::integer
      FROM public.lotes l
      WHERE l.producto_id = OLD.producto_id
    ), 0)
    WHERE id = OLD.producto_id;
  END IF;

  UPDATE public.productos
  SET stock = COALESCE((
    SELECT SUM(l.cantidad_actual)::integer
    FROM public.lotes l
    WHERE l.producto_id = v_producto_id
  ), 0)
  WHERE id = v_producto_id;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- =============================================================================
-- 2. AJUSTE DE DEFAULT E HISTÓRICO DE public.pedidos.stock_descontado
-- =============================================================================
-- Solo las RPCs/operaciones que efectivamente descuentan stock deben marcar true.
ALTER TABLE public.pedidos
  ALTER COLUMN stock_descontado SET DEFAULT false;

-- Consistencia histórica: cancelados en false; presenciales activos/entregados en true
UPDATE public.pedidos
SET stock_descontado = false
WHERE estado = 'cancelado'
  AND stock_descontado = true;

UPDATE public.pedidos
SET stock_descontado = true
WHERE tipo_entrega = 'Presencial'
  AND estado <> 'cancelado'
  AND stock_descontado = false;

-- =============================================================================
-- 3. ACTUALIZACIÓN FEFO SIN LOTES VENCIDOS EN descontar_stock_pos
-- =============================================================================
CREATE OR REPLACE FUNCTION public.descontar_stock_pos(
  p_producto_id uuid,
  p_negocio_id uuid,
  p_cantidad int
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_nombre text;
  v_stock_actual integer;
  v_nuevo_stock integer;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_lote record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para descontar stock.';
  END IF;

  IF p_cantidad IS NULL OR p_cantidad <= 0 THEN
    RAISE EXCEPTION 'La cantidad a descontar debe ser mayor a 0.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.negocios
    WHERE id = p_negocio_id
      AND owner_id = auth.uid()
      AND activo = true
  ) THEN
    RAISE EXCEPTION 'No tienes permisos sobre el inventario de este negocio.';
  END IF;

  SELECT nombre, stock
  INTO v_nombre, v_stock_actual
  FROM public.productos
  WHERE id = p_producto_id
    AND negocio_id = p_negocio_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Producto no encontrado en el negocio activo.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.lotes
    WHERE producto_id = p_producto_id
      AND negocio_id = p_negocio_id
  ) INTO v_tiene_lotes;

  IF v_tiene_lotes THEN
    v_restante := p_cantidad;

    -- Algoritmo FEFO + FIFO excluyendo estrictamente lotes ya vencidos
    FOR v_lote IN
      SELECT id, cantidad_actual
      FROM public.lotes
      WHERE producto_id = p_producto_id
        AND negocio_id = p_negocio_id
        AND cantidad_actual > 0
        AND (fecha_vencimiento IS NULL OR fecha_vencimiento >= v_hoy_lima)
      ORDER BY fecha_vencimiento ASC NULLS LAST, fecha_ingreso ASC, id ASC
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
      RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente en lotes para "%" (disponible vigente: %, solicitado: %).',
        v_nombre, (p_cantidad - v_restante), p_cantidad;
    END IF;

    SELECT stock
    INTO v_nuevo_stock
    FROM public.productos
    WHERE id = p_producto_id;

    RETURN v_nuevo_stock;
  END IF;

  IF COALESCE(v_stock_actual, 0) < p_cantidad THEN
    RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, solicitado: %).',
      v_nombre, COALESCE(v_stock_actual, 0), p_cantidad;
  END IF;

  UPDATE public.productos
  SET stock = stock - p_cantidad
  WHERE id = p_producto_id
    AND negocio_id = p_negocio_id
  RETURNING stock INTO v_nuevo_stock;

  RETURN v_nuevo_stock;
END;
$$;

REVOKE ALL ON FUNCTION public.descontar_stock_pos(uuid, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.descontar_stock_pos(uuid, uuid, int) TO authenticated;

-- =============================================================================
-- 4. ACTUALIZACIÓN DE registrar_pedido_seguro (EXCLUYE LOTES VENCIDOS)
-- =============================================================================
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
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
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
      OR v_comp ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$'
      OR v_comp ~ '^https://cqoqabnuzjxozxmcvjnl\.supabase\.co/storage/v1/object/(public|sign|authenticated)/comprobantes/([0-9a-fA-F-]{36}/)?pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$'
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

      -- FEFO + FIFO excluyendo estrictamente lotes vencidos
      FOR v_lote IN
        SELECT l.id, l.cantidad_actual
        FROM public.lotes l
        WHERE l.producto_id = v_prod.id
          AND l.negocio_id = p_negocio_id
          AND l.cantidad_actual > 0
          AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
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
        RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente para "%" (disponible vigente: %, solicitado: %).',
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

-- =============================================================================
-- 5. PRIORIZAR LOTES NO VENCIDOS AL REINTEGRAR STOCK POR CANCELACIÓN
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_reintegrar_stock_cancelacion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_item record;
  v_prod_id uuid;
  v_prod_found uuid;
  v_tiene_lotes boolean;
  v_lote_id uuid;
BEGIN
  IF OLD.estado = 'cancelado' AND NEW.estado IS DISTINCT FROM 'cancelado' THEN
    RAISE EXCEPTION 'No se puede reactivar un pedido ya cancelado. Registra un nuevo pedido.';
  END IF;

  IF OLD.estado IS DISTINCT FROM 'cancelado'
     AND NEW.estado = 'cancelado'
     AND NEW.stock_descontado = true THEN

    UPDATE public.pedidos
    SET stock_descontado = false
    WHERE id = NEW.id
      AND stock_descontado = true;

    IF NOT FOUND THEN
      RETURN NEW;
    END IF;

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
        SELECT l.id
        INTO v_lote_id
        FROM public.lotes l
        WHERE l.producto_id = v_prod_id
          AND l.negocio_id = NEW.negocio_id
        ORDER BY
          (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima) DESC,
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
        END IF;
      ELSE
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

-- =============================================================================
-- 6. RPC ATÓMICA TRANSACCIONAL PARA POS FÍSICO Y VENTA RÁPIDA (EXPRESS)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.registrar_venta_pos_atomica(
  p_negocio_id uuid,
  p_metodo_pago text,
  p_items jsonb,
  p_cliente_nombre text DEFAULT 'Cliente POS',
  p_es_express boolean DEFAULT false,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_hoy_lima date := (now() AT TIME ZONE 'America/Lima')::date;
  v_pedido_id uuid;
  v_numero_pedido bigint;
  v_total numeric(10,2) := 0;
  v_cliente text;
  v_metodo text;
  v_item jsonb;
  v_qty integer;
  v_sub numeric(10,2);
  v_req record;
  v_prod record;
  v_lote record;
  v_tiene_lotes boolean;
  v_restante integer;
  v_descontar integer;
  v_precio_unit numeric(10,2);
  v_subtotal_item numeric(10,2);
  v_existente record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para registrar una venta presencial.';
  END IF;

  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.negocios n
    WHERE n.id = p_negocio_id
      AND n.owner_id = auth.uid()
      AND n.activo = true
  ) THEN
    RAISE EXCEPTION 'No tienes permisos sobre este negocio o la cuenta se encuentra suspendida.';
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
        'duplicado', true
      );
    END IF;
  END IF;

  v_cliente := COALESCE(NULLIF(btrim(COALESCE(p_cliente_nombre, '')), ''), 'Cliente POS');
  IF length(v_cliente) > 100 THEN
    RAISE EXCEPTION 'El nombre del cliente supera los 100 caracteres.';
  END IF;

  v_metodo := btrim(COALESCE(p_metodo_pago, ''));
  IF v_metodo = '' OR length(v_metodo) > 60 THEN
    RAISE EXCEPTION 'El método de pago es obligatorio (máx. 60 caracteres).';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'La venta debe contener una lista válida de productos.';
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'La venta debe contener entre 1 y 100 ítems.';
  END IF;

  -- Validar estructura de ítems antes de escribir
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item ->> 'producto_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Producto inválido en el detalle de venta.';
    END IF;

    IF COALESCE(v_item ->> 'cantidad', '') !~ '^[0-9]{1,4}$' THEN
      RAISE EXCEPTION 'Cantidad inválida en el detalle de venta.';
    END IF;
    v_qty := (v_item ->> 'cantidad')::integer;
    IF v_qty < 1 OR v_qty > 1000 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 1000.';
    END IF;

    IF p_es_express THEN
      BEGIN
        v_sub := round(COALESCE((v_item ->> 'subtotal')::numeric, -1), 2);
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Subtotal inválido en Venta Express.';
      END;
      IF v_sub < 0 OR v_sub > 999999.99 THEN
        RAISE EXCEPTION 'El subtotal de cada ítem debe ser mayor o igual a 0.';
      END IF;
    END IF;
  END LOOP;

  -- Insertar cabecera del pedido con manejo idempotente
  BEGIN
    INSERT INTO public.pedidos (
      negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
      direccion, metodo_pago, total, estado, idempotency_key, stock_descontado
    )
    VALUES (
      p_negocio_id, v_cliente, 'Presencial', 'Presencial',
      NULL, v_metodo, 0, 'entregado', p_idempotency_key, true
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
        'duplicado', true
      );
    END IF;
    RAISE;
  END;

  -- Descontar stock FEFO/FIFO (excluyendo vencidos) e insertar pedido_items en orden determinista
  FOR v_req IN
    SELECT
      (elem ->> 'producto_id')::uuid AS prod_id,
      SUM((elem ->> 'cantidad')::integer)::integer AS cantidad_total,
      SUM(CASE WHEN p_es_express THEN round(COALESCE((elem ->> 'subtotal')::numeric, 0), 2) ELSE 0 END)::numeric(10,2) AS subtotal_total
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem ->> 'producto_id')::uuid
    ORDER BY (elem ->> 'producto_id')::uuid ASC
  LOOP
    SELECT pr.id, pr.nombre, pr.precio, pr.stock
    INTO v_prod
    FROM public.productos pr
    WHERE pr.id = v_req.prod_id
      AND pr.negocio_id = p_negocio_id
      AND pr.activo = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El producto solicitado no existe o está inactivo en este negocio.';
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
          AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= v_hoy_lima)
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
        RAISE EXCEPTION 'Stock vigente (no vencido) insuficiente para "%" (disponible vigente: %, solicitado: %).',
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

    IF p_es_express THEN
      v_subtotal_item := round(v_req.subtotal_total, 2);
      v_precio_unit := round(v_subtotal_item / v_req.cantidad_total, 2);
    ELSE
      v_precio_unit := v_prod.precio;
      v_subtotal_item := round(v_prod.precio * v_req.cantidad_total, 2);
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_precio_unit, v_req.cantidad_total, v_subtotal_item
    );

    v_total := v_total + v_subtotal_item;
  END LOOP;

  UPDATE public.pedidos SET total = v_total WHERE id = v_pedido_id;

  RETURN jsonb_build_object(
    'id', v_pedido_id,
    'numero_pedido', v_numero_pedido,
    'total', v_total,
    'duplicado', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_venta_pos_atomica(uuid, text, jsonb, text, boolean, uuid) TO authenticated;

COMMIT;
