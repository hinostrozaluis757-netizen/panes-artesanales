-- ARCHIVO: sql/17_stock_checkout_online.sql
-- =============================================================================
-- CHECKOUT ONLINE ATÓMICO CON VALIDACIÓN Y DESCUENTO DE STOCK FEFO/FIFO
-- =============================================================================
-- PRERREQUISITOS:
--   * sql/03_modulo_lotes.sql (tabla public.lotes y trigger trg_sincronizar_stock_producto)
--   * sql/11_metodos_pago_negocios.sql (tabla public.negocios_pagos)
--   * sql/16_checkout_rpc.sql (columna pedidos.idempotency_key, índice único y firma 9 params)
--
-- RESPALDO PREVIO SUGERIDO (solo lectura):
--   SELECT pg_get_functiondef(
--     'public.registrar_pedido_seguro(uuid,text,text,text,text,text,text,jsonb,uuid)'::regprocedure
--   );
--
-- GARANTÍAS:
--   1. Mantiene la firma exacta de 9 parámetros compatible con js/script.js.
--   2. Preserva la idempotencia por (negocio_id, idempotency_key) evitando doble descuento.
--   3. Bloquea filas en public.productos con FOR UPDATE en orden determinista de producto_id
--      para prevenir deadlocks y condiciones de carrera bajo compras concurrentes.
--   4. Consume registros de public.lotes (cantidad_actual > 0) en orden FEFO + FIFO:
--      fecha_vencimiento ASC NULLS LAST, fecha_ingreso ASC, id ASC, dejando que
--      trg_sincronizar_stock_producto actualice public.productos.stock.
--   5. Respaldo seguro: si el producto tiene stock sin filas en public.lotes, descuenta
--      directo en public.productos.stock con guarda stock >= cantidad.
-- =============================================================================

BEGIN;

-- Verificación de prerrequisitos antes de reemplazar la función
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
  -- 1. Negocio activo
  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.negocios WHERE id = p_negocio_id AND activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  -- 2. Reintento con la misma clave: devolver el pedido ya creado sin volver a descontar stock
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

  -- 3. Validación de datos del cliente y entrega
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

  -- 4. Método de pago habilitado en ESTE negocio (public.negocios_pagos)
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

  -- 5. Validación de comprobante en bucket "comprobantes"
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

  -- 6. Validación estructural de p_items antes de insertar el pedido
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

  -- 7. Inserción del pedido (resuelve carreras con misma idempotency_key vía índice único)
  BEGIN
    INSERT INTO public.pedidos (
      negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
      direccion, metodo_pago, total, estado, comprobante_url, idempotency_key
    )
    VALUES (
      p_negocio_id, v_nombre, v_telefono, p_tipo_entrega,
      v_direccion, v_metodo_pago, 0, 'pendiente', v_comp, p_idempotency_key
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

  -- 8. Bloqueo FOR UPDATE, validación de stock y descuento atómico FEFO/FIFO por producto_id ordenado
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

    -- Bloqueo exclusivo de la fila del producto perteneciente a esta tienda activa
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

    -- Verificar si el producto opera con registros en public.lotes
    SELECT EXISTS (
      SELECT 1
      FROM public.lotes l
      WHERE l.producto_id = v_prod.id
        AND l.negocio_id = p_negocio_id
    ) INTO v_tiene_lotes;

    IF v_tiene_lotes THEN
      v_restante := v_req.cantidad_total;

      -- Algoritmo FEFO + FIFO: primero el lote próximo a vencer, luego el más antiguo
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
      -- trg_sincronizar_stock_producto actualiza public.productos.stock automáticamente
    ELSE
      -- Respaldo si existiera stock en productos sin filas asociadas en public.lotes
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

COMMIT;

-- =============================================================================
-- VERIFICACIONES POST-EJECUCIÓN (SOLO LECTURA, COMENTADAS)
-- =============================================================================
-- 1) Verificar que existe una sola firma (9 parámetros):
-- SELECT oid::regprocedure FROM pg_proc WHERE proname = 'registrar_pedido_seguro';
-- 2) Verificar permisos de ejecución:
-- SELECT has_function_privilege('anon', 'public.registrar_pedido_seguro(uuid,text,text,text,text,text,text,jsonb,uuid)', 'EXECUTE');
