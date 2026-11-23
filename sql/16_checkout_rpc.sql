-- ARCHIVO: sql/16_checkout_rpc.sql
-- =============================================================================
-- CHECKOUT ÚNICAMENTE POR public.registrar_pedido_seguro (VERSIÓN 2, COMPATIBLE)
-- =============================================================================
-- ORDEN DE DESPLIEGUE (ver también sql/16b_cerrar_insert_directo.sql):
--   1) Ejecutar ESTE archivo (compatible con el front viejo y el nuevo).
--   2) Publicar el front (js/script.js + js/sw.js).
--   3) Verificar pedidos reales y recién entonces ejecutar sql/16b.
--
-- ANTES DE EJECUTAR (respaldo de la definición de producción, por si el rollback
-- debe devolver exactamente lo desplegado y no lo que dice sql/10):
--   SELECT pg_get_functiondef(
--     'public.registrar_pedido_seguro(uuid,text,text,text,text,text,text,jsonb)'::regprocedure);
--
-- DISEÑO:
-- * Firma COMPATIBLE: se agrega p_idempotency_key uuid DEFAULT NULL al final. Un
--   cliente que llame con los 8 parámetros originales sigue funcionando.
--   Se elimina la firma vieja de 8 parámetros dentro de la misma transacción para
--   no dejar dos sobrecargas (PostgREST respondería "best candidate" ambiguo).
-- * Idempotencia: se eligió CLAVE DE IDEMPOTENCIA enviada por el cliente (columna
--   pedidos.idempotency_key + índice único parcial por negocio) en lugar de una
--   ventana de tiempo, porque:
--     - Una ventana de 15 s bloquea pedidos legítimos idénticos (mismo cliente que
--       repite una compra) y NO protege si la red tarda más de 15 s en reintentar.
--     - La clave identifica el INTENTO, no el contenido: reintentar tras un corte de
--       red devuelve el mismo pedido sin duplicarlo, y una compra nueva (clave
--       nueva) nunca se rechaza.
--     - El índice único resuelve la carrera de dos peticiones simultáneas: la
--       segunda cae en unique_violation y devuelve el pedido ya creado.
--   Si p_idempotency_key es NULL (front viejo) no hay deduplicación, igual que hoy.
-- * SECURITY DEFINER con search_path fijo. Precios, totales y pertenencia de cada
--   producto se resuelven en el servidor.
-- =============================================================================

BEGIN;

-- 1. Clave de idempotencia por intento + índice único parcial por negocio
ALTER TABLE public.pedidos
  ADD COLUMN IF NOT EXISTS idempotency_key uuid NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_pedidos_negocio_idempotency
  ON public.pedidos (negocio_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMENT ON COLUMN public.pedidos.idempotency_key IS
  'UUID generado por el navegador por intento de checkout; evita pedidos duplicados por doble clic o reintento de red.';

-- 2. Reemplazo de la RPC (se elimina la firma de 8 parámetros para evitar sobrecarga ambigua)
DROP FUNCTION IF EXISTS public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb);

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
  v_prod record;
  v_qty integer;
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
  -- Negocio activo
  IF p_negocio_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.negocios WHERE id = p_negocio_id AND activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  -- Reintento con la misma clave: devolver el pedido ya creado (idempotente)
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

  -- Longitudes y obligatoriedad de textos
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

  -- Método de pago: debe estar activo en ESTE negocio (public.negocios_pagos)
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

  -- Comprobante: solo ruta del bucket "comprobantes" de ESTE proyecto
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

  -- Lista de ítems
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'El pedido debe contener una lista válida de productos.';
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'El pedido debe contener entre 1 y 50 ítems.';
  END IF;

  -- Pedido (la carrera entre dos llamadas con la misma clave la resuelve el índice único)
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

  -- Ítems: cada producto debe ser activo y de ESTE negocio; precio y subtotal del servidor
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

    SELECT pr.id, pr.nombre, pr.precio
    INTO v_prod
    FROM public.productos pr
    WHERE pr.id = (v_item ->> 'producto_id')::uuid
      AND pr.negocio_id = p_negocio_id
      AND pr.activo = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Producto inválido o no perteneciente a esta tienda.';
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_prod.precio, v_qty, v_prod.precio * v_qty
    );

    v_items_out := v_items_out || jsonb_build_array(jsonb_build_object(
      'nombre', v_prod.nombre,
      'cantidad', v_qty,
      'precio_unitario', v_prod.precio,
      'subtotal', v_prod.precio * v_qty
    ));
    v_total := v_total + (v_prod.precio * v_qty);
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
-- 1) Una sola firma, 9 parámetros:
-- SELECT oid::regprocedure FROM pg_proc WHERE proname = 'registrar_pedido_seguro';
-- 2) Índice único parcial:
-- SELECT indexdef FROM pg_indexes WHERE indexname = 'ux_pedidos_negocio_idempotency';
-- 3) Permisos (anon y authenticated deben poder ejecutar; PUBLIC no):
-- SELECT has_function_privilege('anon', 'public.registrar_pedido_seguro(uuid,text,text,text,text,text,text,jsonb,uuid)', 'EXECUTE');
