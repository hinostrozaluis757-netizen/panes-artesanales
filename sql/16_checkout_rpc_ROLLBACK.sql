-- ARCHIVO: sql/16_checkout_rpc_ROLLBACK.sql
-- =============================================================================
-- ROLLBACK DE sql/16_checkout_rpc.sql
-- =============================================================================
-- ADVERTENCIAS:
-- 1. Borra la columna pedidos.idempotency_key (se pierden las claves guardadas;
--    los pedidos y sus ítems NO se tocan).
-- 2. Restaura la RPC de 8 parámetros tal como está en sql/10_gobernanza_y_blindaje.sql.
--    Si el respaldo de pg_get_functiondef tomado antes de ejecutar sql/16 difiere
--    de sql/10, usa ese respaldo en lugar del cuerpo de abajo.
-- 3. Si ya se ejecutó sql/16b, el front que use la RPC sigue funcionando; el front
--    viejo (INSERT directo) NO. Haz primero el rollback de sql/16b si vuelves al
--    front anterior.
-- 4. Un front nuevo (que envía p_idempotency_key) deja de funcionar tras este
--    rollback: revierte también el front.
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb, uuid);

CREATE OR REPLACE FUNCTION public.registrar_pedido_seguro(
  p_negocio_id uuid,
  p_nombre text,
  p_telefono text,
  p_tipo_entrega text,
  p_direccion text,
  p_metodo_pago text,
  p_comprobante_url text,
  p_items jsonb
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
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.negocios WHERE id = p_negocio_id AND activo = true
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no existe o se encuentra inactiva.';
  END IF;

  v_nombre := trim(COALESCE(p_nombre, ''));
  IF v_nombre = '' OR length(v_nombre) > 100 THEN
    RAISE EXCEPTION 'El nombre del cliente es obligatorio (máx. 100 caracteres).';
  END IF;

  v_telefono := trim(COALESCE(p_telefono, ''));
  IF v_telefono = '' OR length(v_telefono) > 30 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (máx. 30 caracteres).';
  END IF;

  IF p_tipo_entrega IS NULL OR p_tipo_entrega NOT IN ('Delivery', 'Recojo en local', 'Consumo en local') THEN
    RAISE EXCEPTION 'Tipo de entrega no permitido.';
  END IF;

  v_direccion := NULLIF(trim(COALESCE(p_direccion, '')), '');
  IF v_direccion IS NOT NULL AND length(v_direccion) > 300 THEN
    RAISE EXCEPTION 'La dirección supera el máximo permitido (300 caracteres).';
  END IF;

  v_metodo_pago := trim(COALESCE(p_metodo_pago, ''));
  IF v_metodo_pago = '' OR length(v_metodo_pago) > 60 THEN
    RAISE EXCEPTION 'El método de pago es obligatorio (máx. 60 caracteres).';
  END IF;

  -- Validación de comprobante_url según js/script.js (ruta relativa pedidos/...) o URL Storage del proyecto
  v_comp := NULLIF(trim(COALESCE(p_comprobante_url, '')), '');
  IF v_comp IS NOT NULL THEN
    IF position('..' in v_comp) > 0 OR v_comp LIKE '%..%' THEN
      RAISE EXCEPTION 'Comprobante inválido: ruta no permitida.';
    END IF;

    IF NOT (
      (v_comp ~ '^pedidos/[A-Za-z0-9][A-Za-z0-9._-]{0,200}$')
      OR (
        v_comp LIKE 'https://cqoqabnuzjxozxmcvjnl.supabase.co/storage/v1/%'
        AND v_comp !~ '\s'
        AND length(v_comp) <= 500
      )
    ) THEN
      RAISE EXCEPTION 'Comprobante inválido: debe ser una ruta de Storage válida o URL HTTPS del proyecto.';
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'El pedido debe contener una lista válida de productos.';
  END IF;

  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'El pedido debe contener entre 1 y 50 ítems.';
  END IF;

  INSERT INTO public.pedidos (
    negocio_id, cliente_nombre, cliente_telefono, tipo_entrega,
    direccion, metodo_pago, total, estado, comprobante_url
  )
  VALUES (
    p_negocio_id, v_nombre, v_telefono, p_tipo_entrega,
    v_direccion, v_metodo_pago, 0, 'pendiente', v_comp
  )
  RETURNING id, numero_pedido INTO v_pedido_id, v_numero_pedido;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := COALESCE((v_item ->> 'cantidad')::integer, 0);
    IF v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'La cantidad por producto debe estar entre 1 y 100.';
    END IF;

    SELECT id, nombre, precio
    INTO v_prod
    FROM public.productos
    WHERE id = (v_item ->> 'producto_id')::uuid
      AND negocio_id = p_negocio_id
      AND activo = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Producto inválido o no perteneciente a esta tienda.';
    END IF;

    INSERT INTO public.pedido_items (
      pedido_id, producto_id, producto_nombre, precio_unitario, cantidad, subtotal
    )
    VALUES (
      v_pedido_id, v_prod.id::text, v_prod.nombre, v_prod.precio, v_qty, v_prod.precio * v_qty
    );

    v_total := v_total + (v_prod.precio * v_qty);
  END LOOP;

  UPDATE public.pedidos SET total = v_total WHERE id = v_pedido_id;

  RETURN jsonb_build_object('id', v_pedido_id, 'numero_pedido', v_numero_pedido);
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_pedido_seguro(uuid, text, text, text, text, text, text, jsonb) TO anon, authenticated;

DROP INDEX IF EXISTS public.ux_pedidos_negocio_idempotency;

ALTER TABLE public.pedidos
  DROP COLUMN IF EXISTS idempotency_key;

COMMIT;
