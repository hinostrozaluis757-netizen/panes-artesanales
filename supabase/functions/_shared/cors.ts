// ARCHIVO: supabase/functions/_shared/cors.ts
// Configuración compartida y parametrizable de CORS para Edge Functions.

const DEFAULT_ALLOWED_ORIGINS = [
  'https://hinostrozaluis757-netizen.github.io',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
];

function cargarOrigenesPermitidos(): Set<string> {
  const raw = typeof Deno !== 'undefined' && Deno.env
    ? (Deno.env.get('ALLOWED_ORIGINS') || '')
    : '';

  const parsed = raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  return new Set(parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS);
}

const ALLOWED_ORIGINS = cargarOrigenesPermitidos();

export function buildCorsHeaders(
  req: Request,
  allowedMethods = 'POST, OPTIONS',
): Record<string, string> {
  const origin = (req.headers.get('Origin') || '').trim().replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': allowedMethods,
    'Vary': 'Origin',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function jsonResponse(
  req: Request,
  payload: unknown,
  status = 200,
  allowedMethods = 'POST, OPTIONS',
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...buildCorsHeaders(req, allowedMethods),
      'Content-Type': 'application/json',
    },
  });
}
