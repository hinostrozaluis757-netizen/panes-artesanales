-- =============================================================================
-- ARCHIVO: sql/22_hardening_maps.sql
-- DESCRIPCIÓN: Endurecimiento de validación para ubicación y URLs de Google Maps
--   en public.negocios.
--
-- ALCANCE:
--   1. Normaliza valores legados de google_maps_url (extrae src de <iframe> si
--      corresponde a un dominio Google Maps válido, o limpia valores inválidos).
--   2. Restringe direccion a <= 240 caracteres.
--   3. Exige que google_maps_url sea NULL o use HTTPS estrictamente contra
--      dominios oficiales de Google Maps (google.<tld>, maps.app.goo.gl o
--      goo.gl/maps/...), sin credenciales embebidas ni '..'.
--
-- IDEMPOTENTE: Sí. Ejecutar después de sql/21_storage_rls_y_planes.sql.
-- =============================================================================

BEGIN;

-- 1. Limpieza segura de datos existentes antes de aplicar restricciones CHECK
UPDATE public.negocios
SET google_maps_url = CASE
  WHEN google_maps_url IS NULL OR btrim(google_maps_url) = '' THEN NULL
  ELSE COALESCE(
    substring(btrim(google_maps_url) FROM '(?i)<iframe[^>]+src\s*=\s*["''](https://[^"'']+)["'']'),
    btrim(google_maps_url)
  )
END
WHERE google_maps_url IS NOT NULL;

UPDATE public.negocios
SET google_maps_url = NULL
WHERE google_maps_url IS NOT NULL
  AND NOT (
    length(btrim(google_maps_url)) <= 1000
    AND position('..' in google_maps_url) = 0
    AND google_maps_url !~ '^https://[^/?#]*@'
    AND btrim(google_maps_url) ~* '^https://(((www\.|maps\.)?google\.(com(\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})(/|$))|(maps\.app\.goo\.gl/)|(goo\.gl/maps/))'
  );

UPDATE public.negocios
SET direccion = left(btrim(direccion), 240)
WHERE direccion IS NOT NULL
  AND length(btrim(direccion)) > 240;

UPDATE public.negocios
SET direccion = NULL
WHERE direccion IS NOT NULL
  AND btrim(direccion) = '';

-- 2. Restricción de longitud en direccion
ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_direccion_len_chk;

ALTER TABLE public.negocios
  ADD CONSTRAINT negocios_direccion_len_chk
  CHECK (
    direccion IS NULL
    OR length(btrim(direccion)) <= 240
  );

-- 3. Restricción estricta de origen Google Maps HTTPS en google_maps_url
ALTER TABLE public.negocios
  DROP CONSTRAINT IF EXISTS negocios_google_maps_url_chk;

ALTER TABLE public.negocios
  ADD CONSTRAINT negocios_google_maps_url_chk
  CHECK (
    google_maps_url IS NULL
    OR (
      length(btrim(google_maps_url)) <= 1000
      AND position('..' in google_maps_url) = 0
      AND google_maps_url !~ '^https://[^/?#]*@'
      AND btrim(google_maps_url) ~* '^https://(((www\.|maps\.)?google\.(com(\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})(/|$))|(maps\.app\.goo\.gl/)|(goo\.gl/maps/))'
    )
  );

COMMIT;
