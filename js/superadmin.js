// ARCHIVO: js/superadmin.js
// Frame-buster contra clickjacking (mitigación en cliente complementaria a CSP)
if (window.top !== window.self) {
  try {
    window.top.location = window.self.location;
  } catch (_) {
    if (document.documentElement) {
      document.documentElement.innerHTML = '';
    }
  }
  throw new Error('Acceso bloqueado dentro de un marco.');
}

const PLANES_NEGOCIO = {
  basico: { label: 'Básico', badgeClass: 'bg-secondary-subtle text-dark border border-secondary-subtle' },
  pro: { label: 'Pro', badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle' },
  enterprise: { label: 'Enterprise', badgeClass: 'bg-dark text-warning border border-dark' }
};

const GIROS_NEGOCIO = (window.GIROS_CONFIG && window.GIROS_CONFIG.giros)
  ? Object.fromEntries(
      Object.entries(window.GIROS_CONFIG.giros).map(([clave, g]) => [
        clave,
        { label: g.superadminLabel || clave, badgeClass: g.superadminBadgeClass || 'bg-secondary-subtle text-dark border' }
      ])
    )
  : {
      general: { label: 'Tienda General / Otros', badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle' }
    };

const ACCIONES_AUDITORIA = {
  CREAR_NEGOCIO: { label: 'CREAR NEGOCIO', badgeClass: 'bg-success-subtle text-success border border-success-subtle' },
  EDITAR_NEGOCIO: { label: 'EDITAR NEGOCIO', badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle' },
  EDITAR_PLAN: { label: 'EDITAR PLAN', badgeClass: 'bg-primary text-white border border-primary' },
  EDITAR_PAGOS: { label: 'EDITAR PAGOS', badgeClass: 'bg-success-subtle text-success border border-success-subtle' },
  CREAR_PRODUCTOS_LOTE: { label: 'ALTA PRODUCTOS IA', badgeClass: 'bg-info-subtle text-info-emphasis border border-info-subtle' },
  MERMA_LOTE: { label: 'MERMA LOTE', badgeClass: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle' },
  ACTIVAR_NEGOCIO: { label: 'ACTIVAR NEGOCIO', badgeClass: 'bg-info-subtle text-info-emphasis border border-info-subtle' },
  SUSPENDER_NEGOCIO: { label: 'SUSPENDER NEGOCIO', badgeClass: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle' },
  SNAPSHOT_NEGOCIO: { label: 'RESPALDO SNAPSHOT', badgeClass: 'bg-dark-subtle text-dark border border-dark-subtle' },
  ELIMINAR_NEGOCIO: { label: 'ELIMINAR NEGOCIO', badgeClass: 'bg-danger-subtle text-danger border border-danger-subtle' }
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

function mostrarErrorConfiguracion(mensaje) {
  ['#loginView', '#accessDeniedView', '#authErrorView', '#dashboardView'].forEach(sel => {
    const el = $(sel);
    if (el) el.classList.add('d-none');
  });
  const banner = $('#configErrorBanner');
  const msgEl = $('#configErrorBannerMsg');
  if (msgEl) msgEl.textContent = mensaje;
  if (banner) banner.classList.remove('d-none');
}

let supabaseClient = null;
try {
  if (window.supabase && window.SUPABASE_URL && window.SUPABASE_ANON_KEY) {
    supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
  } else {
    mostrarErrorConfiguracion('Faltan las llaves de conexión (SUPABASE_URL / SUPABASE_ANON_KEY) en js/config.js.');
  }
} catch (e) {
  mostrarErrorConfiguracion('No se pudo inicializar el cliente de Supabase: ' + (e?.message || 'Error desconocido'));
}

let allNegocios = [];
let filtroEstado = 'todos';
let textoBusqueda = '';
let slugEditadoManualmente = false;
let creacionEnCurso = false;
let edicionEnCurso = false;
let suspensionEnCurso = false;
let snapshotEnCurso = false;
let eliminacionEnCurso = false;
let deleteSnapshotState = null;
let ultimasCredenciales = null;
let currentSuperadminUser = null;
let lastEvaluatedUserId = null;
let evaluatingUserIdInFlight = null;
let evaluandoSesionSeq = 0;

const esUrlHttpValida = (u) => {
  const s = String(u || '').trim();
  if (!s) return true;
  if (s.length > 500) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
};
const esUrlBucketNegociosMediaSuperadmin = (u, negocioId = null) => {
  const s = String(u || '').trim();
  if (!s) return true;
  if (s.length > 500 || s.includes('..')) return false;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:') return false;
    const baseSupa = window.SUPABASE_URL ? new URL(window.SUPABASE_URL) : null;
    if (!baseSupa || parsed.origin !== baseSupa.origin) return false;
    const prefix = '/storage/v1/object/public/negocios-media/';
    if (!parsed.pathname.startsWith(prefix)) return false;
    const objectPath = decodeURIComponent(parsed.pathname.slice(prefix.length));
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/portada-[0-9]+\.(webp|jpg|jpeg|png)$/i.test(objectPath)) {
      return false;
    }
    if (negocioId) {
      const folder = objectPath.split('/')[0].toLowerCase();
      if (folder !== String(negocioId).trim().toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
};
const esHexValido = (h) => /^#[0-9a-f]{6}$/i.test(String(h || '').trim());

const fmtDate = (iso) => {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

function parseFechaIsoLocal(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function fmtFechaCorta(dateStr) {
  const d = parseFechaIsoLocal(dateStr);
  if (!d) return '—';
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function obtenerGobiernoNegocio(negocio) {
  if (!negocio) return { plan: 'basico', fecha_vencimiento_plan: null, motivo_suspension: null };
  const raw = negocio.negocios_gobierno;
  const gob = Array.isArray(raw) ? (raw[0] || {}) : (raw && typeof raw === 'object' ? raw : {});
  return {
    plan: gob.plan || 'basico',
    fecha_vencimiento_plan: gob.fecha_vencimiento_plan || null,
    motivo_suspension: gob.motivo_suspension || null
  };
}

function obtenerBadgeVencimientoPlan(fechaStr) {
  if (!fechaStr) {
    return '<span class="badge bg-light text-muted border rounded-pill">Sin vencimiento</span>';
  }
  const fechaVenc = parseFechaIsoLocal(fechaStr);
  if (!fechaVenc) {
    return '<span class="badge bg-light text-muted border rounded-pill">Sin vencimiento</span>';
  }
  const hoy = new Date();
  const hoyLocal = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  const dias = Math.round((fechaVenc.getTime() - hoyLocal.getTime()) / 86400000);

  if (dias < 0) {
    return `<span class="badge bg-danger rounded-pill" title="Venció el ${esc(fmtFechaCorta(fechaStr))}">Vencido (${Math.abs(dias)}d)</span>`;
  }
  if (dias < 7) {
    return `<span class="badge bg-warning text-dark rounded-pill" title="Vence el ${esc(fmtFechaCorta(fechaStr))}">${dias === 0 ? 'Vence hoy' : `Vence en ${dias}d`}</span>`;
  }
  return `<span class="badge bg-light text-dark border rounded-pill">Vence: ${esc(fmtFechaCorta(fechaStr))}</span>`;
}

function normalizarSlug(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function sanitizarSlugEnEscritura(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}

function truncarUuid(uuid) {
  const s = String(uuid || '').trim();
  if (s.length <= 14) return s || '—';
  return `${s.slice(0, 8)}...${s.slice(-4)}`;
}

function construirUrlRelativa(rutaRelativa) {
  try {
    if (window.location && window.location.href && /^https?:/i.test(window.location.href)) {
      return new URL(rutaRelativa, window.location.href).href;
    }
  } catch {
    // Fallback a ruta relativa simple
  }
  return rutaRelativa;
}

let toastSeq = 0;
function toast(msg, type = 'success') {
  const container = $('#toastContainer');
  if (!container) return;
  const id = 't-' + Date.now() + '-' + (++toastSeq);
  const bg = {
    success: 'text-bg-success',
    danger: 'text-bg-danger',
    warning: 'text-bg-warning',
    info: 'text-bg-info'
  }[type] || 'text-bg-success';

  const toastEl = document.createElement('div');
  toastEl.id = id;
  toastEl.className = `toast ${bg} border-0`;
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.setAttribute('aria-atomic', 'true');

  const flex = document.createElement('div');
  flex.className = 'd-flex';

  const body = document.createElement('div');
  body.className = 'toast-body';
  body.textContent = String(msg ?? '');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = (type === 'warning' || type === 'info')
    ? 'btn-close me-2 m-auto'
    : 'btn-close btn-close-white me-2 m-auto';
  closeBtn.setAttribute('data-bs-dismiss', 'toast');
  closeBtn.setAttribute('aria-label', 'Cerrar');

  flex.appendChild(body);
  flex.appendChild(closeBtn);
  toastEl.appendChild(flex);
  container.appendChild(toastEl);

  if (typeof bootstrap !== 'undefined' && bootstrap.Toast) {
    const t = new bootstrap.Toast(toastEl, { delay: 3500 });
    t.show();
    toastEl.addEventListener('hidden.bs.toast', () => toastEl.remove(), { once: true });
  }
}

async function fetchConTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      if (currentSuperadminUser && !$('#dashboardView')?.classList.contains('d-none')) {
        cargarNegocios().catch(() => {});
      }
      throw new Error('Tiempo de espera agotado: la operación pudo completarse en el servidor. Se actualizó el listado.');
    }
    throw new Error('Error de red al comunicarse con el servidor.');
  } finally {
    clearTimeout(timeoutId);
  }
}

function arrayBufferToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function cifrarContenidoConFrase(plainText, sha256Plain, passphrase) {
  if (!window.crypto || !window.crypto.subtle || typeof window.crypto.getRandomValues !== 'function') {
    throw new Error('Tu navegador no soporta cifrado WebCrypto AES-GCM.');
  }
  const enc = new TextEncoder();
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const iterations = 250000;

  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  const aesKey = await window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    enc.encode(plainText)
  );

  return JSON.stringify({
    formato: 'don-roberto-backup-aes-gcm-v1',
    algoritmo: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iteraciones: iterations,
    salt_b64: arrayBufferToBase64(salt),
    iv_b64: arrayBufferToBase64(iv),
    ciphertext_b64: arrayBufferToBase64(new Uint8Array(cipherBuf)),
    sha256_plaintext: sha256Plain
  }, null, 2);
}

async function descargarRespaldoSnapshot(slug, snapshot, sha256, passphrase = '') {
  const ahora = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  const timestamp = `${ahora.getFullYear()}${pad(ahora.getMonth() + 1)}${pad(ahora.getDate())}_${pad(ahora.getHours())}${pad(ahora.getMinutes())}`;
  const slugLimpio = normalizarSlug(slug) || 'negocio';
  const jsonPlano = JSON.stringify(snapshot, null, 2);

  let contenidoFinal = jsonPlano;
  let nombreArchivo = `respaldo_${slugLimpio}_${timestamp}.json`;

  if (passphrase) {
    contenidoFinal = await cifrarContenidoConFrase(jsonPlano, sha256, passphrase);
    nombreArchivo = `respaldo_${slugLimpio}_${timestamp}.enc.json`;
  }

  const blob = new Blob([contenidoFinal], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return nombreArchivo;
}

async function copiarAlPortapapeles(texto, mensajeExito = 'Copiado al portapapeles ✅') {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(texto);
      toast(mensajeExito, 'success');
      return true;
    }
    if (typeof document !== 'undefined' && document.createElement && document.body) {
      const ta = document.createElement('textarea');
      ta.value = texto;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      if (ok) {
        toast(mensajeExito, 'success');
        return true;
      }
    }
  } catch (err) {
    console.error('Error al copiar:', err);
  }
  toast('No se pudo copiar automáticamente', 'warning');
  return false;
}

function randomIntCrypto(maxExclusive) {
  if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') {
    throw new Error('Este navegador no soporta crypto.getRandomValues.');
  }
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  let val;
  do {
    window.crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % maxExclusive;
}

function generarPasswordSegura(longitud = 14) {
  const len = Math.max(12, Math.min(72, longitud));
  const mayus = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const minus = 'abcdefghijkmnpqrstuvwxyz';
  const nums = '23456789';
  const simbolos = '!@#$%&*';
  const todos = mayus + minus + nums + simbolos;

  const pick = (pool) => pool[randomIntCrypto(pool.length)];
  const chars = [pick(mayus), pick(minus), pick(nums), pick(simbolos)];
  while (chars.length < len) {
    chars.push(pick(todos));
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIntCrypto(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function limpiarCredencialesTemporales() {
  ultimasCredenciales = null;
  if ($('#credNegocioNombre')) $('#credNegocioNombre').textContent = '';
  if ($('#credAdminUrl')) $('#credAdminUrl').textContent = '';
  if ($('#credTiendaUrl')) $('#credTiendaUrl').textContent = '';
  if ($('#credEmail')) $('#credEmail').textContent = '';
  if ($('#credPassword')) $('#credPassword').textContent = '';
  const btnWa = $('#btnEnviarWhatsAppDirecto');
  if (btnWa) {
    btnWa.removeAttribute('href');
    btnWa.classList.add('d-none');
  }
}

function cerrarModalesAbiertos() {
  if (typeof bootstrap === 'undefined' || !bootstrap.Modal) return;
  [
    '#modalCrearNegocio',
    '#modalCredencialesCreadas',
    '#modalEditarNegocio',
    '#modalSuspenderNegocio',
    '#modalAuditoria',
    '#modalEliminarNegocio'
  ].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    const inst = bootstrap.Modal.getInstance(el);
    if (inst) {
      try { inst.hide(); } catch (_) {}
    }
  });
}

// =============================================================================
// HISTORIAL DE AUDITORÍA (SOLO LECTURA DESDE EL CLIENTE)
// =============================================================================
async function cargarLogsAuditoria() {
  if (!supabaseClient) return;
  const tbody = $('#auditoriaTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4">Cargando registros de auditoría...</td></tr>';
  }

  const filtroAccion = String($('#filtroAccionAuditoria')?.value || '').trim();
  let query = supabaseClient
    .from('logs_auditoria')
    .select('id, actor_id, actor_email, accion, entidad, entidad_id, detalles, created_at')
    .order('created_at', { ascending: false })
    .limit(50);

  if (filtroAccion) {
    query = query.eq('accion', filtroAccion);
  }

  const { data, error } = await query;

  if (error) {
    console.error('Error cargando logs_auditoria:', error);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center text-danger py-4">Error al cargar auditoría: ${esc(error.message)}</td></tr>`;
    }
    return;
  }

  renderTablaAuditoria(data || []);
}

function renderTablaAuditoria(logs) {
  const tbody = $('#auditoriaTableBody');
  if (!tbody) return;

  if (!logs.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4">Aún no hay eventos registrados en la bitácora.</td></tr>';
    return;
  }

  tbody.innerHTML = logs.map(log => {
    const infoAccion = ACCIONES_AUDITORIA[log.accion] || {
      label: log.accion || 'EVENTO',
      badgeClass: 'bg-secondary-subtle text-dark border border-secondary-subtle'
    };
    const det = log.detalles && typeof log.detalles === 'object' ? log.detalles : {};
    const nombreNeg = det.nombre ? esc(det.nombre) : '';
    const slugNeg = det.slug ? `<code>?tienda=${esc(det.slug)}</code>` : '';
    const entidadLabel = [nombreNeg, slugNeg].filter(Boolean).join(' · ')
      || `<span class="text-muted small">${esc(log.entidad || 'negocios')} #${esc(truncarUuid(log.entidad_id))}</span>`;
    const actorDisplay = log.actor_email
      ? `<span class="small fw-semibold">${esc(log.actor_email)}</span>`
      : (log.actor_id
          ? `<code class="owner-id-code">${esc(truncarUuid(log.actor_id))}</code>`
          : '<span class="badge bg-secondary-subtle text-dark border">Sistema / Automático</span>');
    const jsonPretty = esc(JSON.stringify(det, null, 2));

    return `
      <tr>
        <td><small class="text-muted text-nowrap">${esc(fmtDate(log.created_at))}</small></td>
        <td><span class="badge ${infoAccion.badgeClass} rounded-pill">${esc(infoAccion.label)}</span></td>
        <td>
          <div>${entidadLabel}</div>
          ${log.entidad_id ? `<small class="text-muted">ID: <code>${esc(truncarUuid(log.entidad_id))}</code></small>` : ''}
        </td>
        <td>${actorDisplay}</td>
        <td>
          <details>
            <summary class="btn btn-sm btn-outline-secondary py-0 px-2 small">Ver JSON</summary>
            <pre class="audit-json-pre bg-light border rounded p-2 mt-2 mb-0">${jsonPretty}</pre>
          </details>
        </td>
      </tr>
    `;
  }).join('');
}

// =============================================================================
// FLUJO DE ACCESO Y SEGURIDAD (ZERO-TRUST POR TABLA superadmins + RLS)
// =============================================================================
function mostrarVista(vista) {
  if ($('#loginView')) $('#loginView').classList.toggle('d-none', vista !== 'login');
  if ($('#accessDeniedView')) $('#accessDeniedView').classList.toggle('d-none', vista !== 'denied');
  if ($('#authErrorView')) $('#authErrorView').classList.toggle('d-none', vista !== 'auth_error');
  if ($('#dashboardView')) $('#dashboardView').classList.toggle('d-none', vista !== 'dashboard');
}

function resetearEstadoSuperadmin() {
  allNegocios = [];
  deleteSnapshotState = null;
  currentSuperadminUser = null;
  limpiarCredencialesTemporales();
  cerrarModalesAbiertos();
  if ($('#userEmail')) $('#userEmail').textContent = '';
  if ($('#tenantsTableBody')) {
    $('#tenantsTableBody').innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Sin sesión activa.</td></tr>';
  }
}

function esErrorTablaSuperadminsInexistente(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .*superadmins.* does not exist/i.test(msg) ||
    /could not find the table.*superadmins/i.test(msg)
  );
}

async function evaluarSesion(session) {
  const seq = ++evaluandoSesionSeq;
  if (!supabaseClient) return;

  if (!session || !session.user?.id) {
    lastEvaluatedUserId = null;
    evaluatingUserIdInFlight = null;
    resetearEstadoSuperadmin();
    mostrarVista('login');
    return;
  }

  evaluatingUserIdInFlight = session.user.id;
  try {
    const { data: superadminRow, error: saError } = await supabaseClient
      .from('superadmins')
      .select('user_id, rol')
      .eq('user_id', session.user.id)
      .eq('activo', true)
      .maybeSingle();

    if (seq !== evaluandoSesionSeq) return;

    if (saError) {
      console.error('Error consultando public.superadmins:', saError);
      lastEvaluatedUserId = null;
      resetearEstadoSuperadmin();
      const bdSinActualizar = esErrorTablaSuperadminsInexistente(saError);
      if ($('#authErrorTitle')) {
        $('#authErrorTitle').textContent = bdSinActualizar
          ? 'Base de datos sin actualizar'
          : 'Error de conexión';
      }
      if ($('#authErrorMsg')) {
        $('#authErrorMsg').textContent = bdSinActualizar
          ? 'La tabla public.superadmins aún no existe. Ejecuta sql/10_gobernanza_y_blindaje.sql en Supabase antes de usar este panel.'
          : 'No se pudo verificar la autorización con el servidor. Verifica tu conexión a internet e intenta nuevamente.';
      }
      mostrarVista('auth_error');
      return;
    }

    if (!superadminRow) {
      lastEvaluatedUserId = null;
      resetearEstadoSuperadmin();
      if ($('#deniedUserEmail')) {
        $('#deniedUserEmail').textContent = session.user.email || truncarUuid(session.user.id);
      }
      mostrarVista('denied');
      return;
    }

    lastEvaluatedUserId = session.user.id;
    currentSuperadminUser = session.user;
    if ($('#userEmail')) $('#userEmail').textContent = session.user.email || truncarUuid(session.user.id);
    mostrarVista('dashboard');
    await cargarNegocios();
  } catch (err) {
    if (seq !== evaluandoSesionSeq) return;
    console.error('Excepción en evaluarSesion:', err);
    lastEvaluatedUserId = null;
    resetearEstadoSuperadmin();
    if ($('#authErrorTitle')) $('#authErrorTitle').textContent = 'Error de conexión';
    if ($('#authErrorMsg')) {
      $('#authErrorMsg').textContent = 'No se pudo conectar con Supabase. Revisa tu red e intenta nuevamente.';
    }
    mostrarVista('auth_error');
  } finally {
    if (evaluatingUserIdInFlight === session.user.id) {
      evaluatingUserIdInFlight = null;
    }
  }
}

async function checkSession() {
  if (!supabaseClient) return;
  try {
    const { data: { session }, error } = await supabaseClient.auth.getSession();
    if (error || !session) {
      lastEvaluatedUserId = null;
      resetearEstadoSuperadmin();
      mostrarVista('login');
      return;
    }
    await evaluarSesion(session);
  } catch (err) {
    console.error('Error en checkSession:', err);
    if ($('#authErrorTitle')) $('#authErrorTitle').textContent = 'Error de conexión';
    if ($('#authErrorMsg')) $('#authErrorMsg').textContent = 'No se pudo comprobar la sesión actual.';
    mostrarVista('auth_error');
  }
}

async function cerrarSesion() {
  if (!supabaseClient) return;
  evaluandoSesionSeq++;
  lastEvaluatedUserId = null;
  evaluatingUserIdInFlight = null;
  resetearEstadoSuperadmin();
  try {
    await supabaseClient.auth.signOut();
  } catch (err) {
    console.error('Error cerrando sesión:', err);
  }
  if ($('#loginPassword')) $('#loginPassword').value = '';
  mostrarVista('login');
}

if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === 'function') {
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session || !session.user) {
      evaluandoSesionSeq++;
      lastEvaluatedUserId = null;
      evaluatingUserIdInFlight = null;
      resetearEstadoSuperadmin();
      if ($('#loginPassword')) $('#loginPassword').value = '';
      mostrarVista('login');
      return;
    }

    if (event === 'TOKEN_REFRESHED') {
      if (lastEvaluatedUserId && String(session.user.id) === String(lastEvaluatedUserId)) {
        currentSuperadminUser = session.user;
      }
      return;
    }

    if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
      const uid = String(session.user.id);
      if (uid === String(lastEvaluatedUserId || '') || uid === String(evaluatingUserIdInFlight || '')) {
        return;
      }
      setTimeout(() => {
        evaluarSesion(session);
      }, 0);
    }
  });
}

if ($('#loginForm')) {
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!supabaseClient) return;

    const btn = $('#loginBtn');
    const origHtml = btn ? btn.innerHTML : '';
    const errEl = $('#loginError');
    if (errEl) errEl.classList.add('d-none');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = 'Verificando...';
    }

    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email: ($('#loginEmail')?.value || '').trim(),
        password: $('#loginPassword')?.value || ''
      });

      if (error || !data?.session) {
        if (errEl) {
          errEl.textContent = '❌ Credenciales incorrectas';
          errEl.classList.remove('d-none');
        }
        return;
      }

      await evaluarSesion(data.session);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  });
}

if ($('#logoutBtn')) $('#logoutBtn').addEventListener('click', cerrarSesion);
if ($('#deniedLogoutBtn')) $('#deniedLogoutBtn').addEventListener('click', cerrarSesion);
if ($('#authErrorLogoutBtn')) $('#authErrorLogoutBtn').addEventListener('click', cerrarSesion);
if ($('#btnReintentarSesion')) $('#btnReintentarSesion').addEventListener('click', checkSession);

// =============================================================================
// KPIs Y TABLA DE INQUILINOS
// =============================================================================
async function cargarNegocios() {
  if (!supabaseClient) return;
  const tbody = $('#tenantsTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Cargando negocios...</td></tr>';
  }

  const { data, error } = await supabaseClient
    .from('negocios')
    .select('id, nombre, slug, whatsapp, email_contacto, logo_url, tipo_negocio, direccion, google_maps_url, hero_imagen_url, hero_titulo_custom, hero_subtitulo_custom, hero_foco, hero_overlay, color_primario, color_secundario, activo, owner_id, created_at, negocios_gobierno(plan, fecha_vencimiento_plan, motivo_suspension)')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error cargando negocios:', error);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="9" class="text-center text-danger py-4">Error al cargar negocios: ${esc(error.message)}</td></tr>`;
    }
    return;
  }

  allNegocios = data || [];
  actualizarKPIs();
  renderTablaNegocios();
}

function actualizarKPIs() {
  const total = allNegocios.length;
  const activos = allNegocios.filter(n => Boolean(n.activo)).length;
  const suspendidos = total - activos;

  if ($('#kpiTotalNegocios')) $('#kpiTotalNegocios').textContent = String(total);
  if ($('#kpiNegociosActivos')) $('#kpiNegociosActivos').textContent = String(activos);
  if ($('#kpiNegociosSuspendidos')) $('#kpiNegociosSuspendidos').textContent = String(suspendidos);
}

function obtenerNegociosFiltrados() {
  const q = textoBusqueda.trim().toLowerCase();
  return allNegocios.filter(n => {
    const activo = Boolean(n.activo);
    if (filtroEstado === 'activos' && !activo) return false;
    if (filtroEstado === 'suspendidos' && activo) return false;
    if (!q) return true;
    const giroInfo = GIROS_NEGOCIO[n.tipo_negocio] || GIROS_NEGOCIO.general;
    const gob = obtenerGobiernoNegocio(n);
    const planInfo = PLANES_NEGOCIO[gob.plan] || PLANES_NEGOCIO.basico;
    const hay = `${n.nombre || ''} ${n.slug || ''} ${n.whatsapp || ''} ${n.owner_id || ''} ${n.tipo_negocio || ''} ${giroInfo.label} ${gob.plan || ''} ${planInfo.label}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderTablaNegocios() {
  const tbody = $('#tenantsTableBody');
  if (!tbody) return;

  const lista = obtenerNegociosFiltrados();
  if (!lista.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">No se encontraron negocios para el filtro actual.</td></tr>';
    return;
  }

  tbody.innerHTML = lista.map(n => {
    const activo = Boolean(n.activo);
    const tiendaUrlRel = `index.html?tienda=${encodeURIComponent(n.slug)}`;
    const badgeEstado = activo
      ? '<span class="badge bg-success-subtle text-success border border-success-subtle rounded-pill">Activo</span>'
      : '<span class="badge bg-danger-subtle text-danger border border-danger-subtle rounded-pill">Suspendido</span>';
    const giroKey = Object.prototype.hasOwnProperty.call(GIROS_NEGOCIO, n.tipo_negocio) ? n.tipo_negocio : 'general';
    const giro = GIROS_NEGOCIO[giroKey];
    const badgeGiro = `<span class="badge ${giro.badgeClass} rounded-pill">${esc(giro.label)}</span>`;

    const gob = obtenerGobiernoNegocio(n);
    const planKey = Object.prototype.hasOwnProperty.call(PLANES_NEGOCIO, gob.plan) ? gob.plan : 'basico';
    const planCfg = PLANES_NEGOCIO[planKey];
    const badgePlan = `<span class="badge ${planCfg.badgeClass} rounded-pill">${esc(planCfg.label)}</span>`;
    const badgeVencimiento = obtenerBadgeVencimientoPlan(gob.fecha_vencimiento_plan);

    const tieneBrandingCustom = Boolean(
      String(n.logo_url || '').trim() ||
      String(n.hero_imagen_url || '').trim() ||
      String(n.hero_titulo_custom || '').trim() ||
      esHexValido(n.color_primario) ||
      esHexValido(n.color_secundario)
    );
    const badgeCustom = tieneBrandingCustom
      ? '<span class="badge bg-dark-subtle text-dark border border-dark-subtle rounded-pill" title="Identidad visual personalizada"><i class="bi bi-palette-fill me-1"></i>Custom</span>'
      : '';

    const motivoHtml = !activo && gob.motivo_suspension
      ? `<div class="small text-danger mt-1"><i class="bi bi-info-circle me-1"></i>${esc(gob.motivo_suspension)}</div>`
      : '';

    const waHtml = n.whatsapp
      ? `<a href="https://wa.me/${encodeURIComponent(String(n.whatsapp).replace(/\D/g, ''))}" target="_blank" rel="noopener noreferrer" class="text-decoration-none text-success fw-semibold"><i class="bi bi-whatsapp me-1"></i>${esc(n.whatsapp)}</a>`
      : '<span class="text-muted small">—</span>';

    return `
      <tr>
        <td>
          <div class="fw-bold text-dark">${esc(n.nombre)}</div>
          <div class="d-flex flex-wrap gap-1 mt-1">${badgeEstado}${badgeGiro}${badgeCustom}</div>
          ${motivoHtml}
        </td>
        <td>
          <a href="${tiendaUrlRel}" target="_blank" rel="noopener noreferrer" class="text-decoration-none fw-semibold" style="color: #1B4D3E;">
            <code>?tienda=${esc(n.slug)}</code> <i class="bi bi-box-arrow-up-right small ms-1"></i>
          </a>
        </td>
        <td>${badgePlan}</td>
        <td>${badgeVencimiento}</td>
        <td>${waHtml}</td>
        <td><small class="text-muted">${esc(fmtDate(n.created_at))}</small></td>
        <td>
          <div class="d-inline-flex align-items-center gap-1">
            <code class="owner-id-code" title="${esc(n.owner_id)}">${esc(truncarUuid(n.owner_id))}</code>
            <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 btn-copy-owner" data-owner-id="${esc(n.owner_id)}" title="Copiar Owner ID completo">
              <i class="bi bi-clipboard"></i>
            </button>
          </div>
        </td>
        <td>
          <div class="form-check form-switch d-flex align-items-center gap-2 mb-0">
            <input class="form-check-input switch-estado-negocio" type="checkbox" role="switch"
              data-id="${esc(n.id)}" aria-label="Activar o suspender ${esc(n.nombre)}" ${activo ? 'checked' : ''}>
            <span class="small fw-semibold ${activo ? 'text-success' : 'text-danger'}">
              ${activo ? 'Activo' : 'Suspendido'}
            </span>
          </div>
        </td>
        <td class="text-end">
          <div class="d-inline-flex gap-1">
            <button type="button" class="btn btn-sm btn-outline-success rounded-pill px-2 btn-copy-store-url" data-slug="${esc(n.slug)}" title="Copiar enlace de tienda">
              <i class="bi bi-link-45deg"></i> Link
            </button>
            <a href="${tiendaUrlRel}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline-dark rounded-pill px-2" title="Abrir tienda">
              <i class="bi bi-shop"></i>
            </a>
            <button type="button" class="btn btn-sm btn-outline-primary rounded-pill px-2 btn-editar-negocio" data-id="${esc(n.id)}" title="Editar identidad, plan y datos">
              <i class="bi bi-pencil-square"></i>
            </button>
            <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-2 btn-eliminar-negocio" data-id="${esc(n.id)}" title="Eliminar negocio">
              <i class="bi bi-trash3-fill"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  $$('#tenantsTableBody .btn-copy-owner').forEach(btn => {
    btn.addEventListener('click', () => copiarAlPortapapeles(btn.dataset.ownerId, 'Owner ID copiado ✅'));
  });

  $$('#tenantsTableBody .btn-copy-store-url').forEach(btn => {
    btn.addEventListener('click', () => {
      const fullUrl = construirUrlRelativa(`index.html?tienda=${encodeURIComponent(btn.dataset.slug)}`);
      copiarAlPortapapeles(fullUrl, 'Enlace de tienda copiado ✅');
    });
  });

  $$('#tenantsTableBody .switch-estado-negocio').forEach(sw => {
    sw.addEventListener('change', () => {
      if (!sw.checked) {
        sw.checked = true;
        abrirModalSuspenderNegocio(sw.dataset.id);
      } else {
        activarNegocio(sw.dataset.id, sw);
      }
    });
  });

  $$('#tenantsTableBody .btn-editar-negocio').forEach(btn => {
    btn.addEventListener('click', () => abrirModalEditarNegocio(btn.dataset.id));
  });

  $$('#tenantsTableBody .btn-eliminar-negocio').forEach(btn => {
    btn.addEventListener('click', () => abrirModalEliminarNegocio(btn.dataset.id));
  });
}

async function activarNegocio(negocioId, switchEl) {
  if (!supabaseClient) return;
  if (switchEl) switchEl.disabled = true;

  try {
    const { data, error } = await supabaseClient.rpc('superadmin_cambiar_estado_negocio', {
      p_negocio_id: negocioId,
      p_activo: true,
      p_motivo: null
    });

    if (error || !data?.ok) {
      throw error || new Error('No se pudo activar el negocio.');
    }

    toast('Negocio activado correctamente ✅', 'success');
    await cargarNegocios();
  } catch (err) {
    console.error('Error activando negocio:', err);
    if (switchEl) switchEl.checked = false;
    toast('Error al activar negocio: ' + (err?.message || 'Desconocido'), 'danger');
  } finally {
    if (switchEl) switchEl.disabled = false;
  }
}

function abrirModalSuspenderNegocio(negocioId) {
  const n = allNegocios.find(item => String(item.id) === String(negocioId));
  if (!n) return;

  const gob = obtenerGobiernoNegocio(n);
  if ($('#suspenderNegId')) $('#suspenderNegId').value = n.id;
  if ($('#suspenderNegocioNombre')) $('#suspenderNegocioNombre').textContent = n.nombre || '';
  if ($('#suspenderMotivoInput')) $('#suspenderMotivoInput').value = gob.motivo_suspension || '';
  if ($('#suspenderNegocioError')) {
    $('#suspenderNegocioError').textContent = '';
    $('#suspenderNegocioError').classList.add('d-none');
  }

  const modalEl = $('#modalSuspenderNegocio');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
}

if ($('#formSuspenderNegocio')) {
  $('#formSuspenderNegocio').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (suspensionEnCurso || !supabaseClient) return;

    const errEl = $('#suspenderNegocioError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }

    const negId = String($('#suspenderNegId')?.value || '').trim();
    const motivo = String($('#suspenderMotivoInput')?.value || '').trim() || null;
    if (!negId) return;

    suspensionEnCurso = true;
    const btn = $('#btnConfirmarSuspender');
    const spinner = $('#spinnerSuspenderNegocio');
    const txtBtn = $('#txtBtnSuspenderNegocio');
    if (btn) btn.disabled = true;
    if (spinner) spinner.classList.remove('d-none');
    if (txtBtn) txtBtn.textContent = 'Suspendiendo...';

    try {
      const { data: resEst, error: errEst } = await supabaseClient.rpc('superadmin_cambiar_estado_negocio', {
        p_negocio_id: negId,
        p_activo: false,
        p_motivo: motivo
      });

      if (errEst || !resEst?.ok) throw errEst || new Error('No se pudo suspender el negocio.');

      const modalEl = $('#modalSuspenderNegocio');
      if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        const inst = bootstrap.Modal.getInstance(modalEl) || bootstrap.Modal.getOrCreateInstance(modalEl);
        inst.hide();
      }

      toast('Negocio suspendido correctamente ⚠️', 'warning');
      await cargarNegocios();
    } catch (err) {
      console.error('Error suspendiendo negocio:', err);
      if (errEl) {
        errEl.textContent = err?.message || 'No se pudo suspender el negocio.';
        errEl.classList.remove('d-none');
      }
    } finally {
      suspensionEnCurso = false;
      if (btn) btn.disabled = false;
      if (spinner) spinner.classList.add('d-none');
      if (txtBtn) txtBtn.innerHTML = '<i class="bi bi-pause-fill me-1"></i> Confirmar Suspensión';
    }
  });
}

if ($('#btnRecargarNegocios')) {
  $('#btnRecargarNegocios').addEventListener('click', cargarNegocios);
}

if ($('#btnAbrirAuditoria')) {
  $('#btnAbrirAuditoria').addEventListener('click', async () => {
    const modalEl = $('#modalAuditoria');
    if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
    await cargarLogsAuditoria();
  });
}

if ($('#btnRecargarAuditoria')) {
  $('#btnRecargarAuditoria').addEventListener('click', cargarLogsAuditoria);
}
if ($('#filtroAccionAuditoria')) {
  $('#filtroAccionAuditoria').addEventListener('change', cargarLogsAuditoria);
}

if ($('#searchTenants')) {
  $('#searchTenants').addEventListener('input', (e) => {
    textoBusqueda = e.target.value || '';
    renderTablaNegocios();
  });
}

$$('#tenantStatusFilter button').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('#tenantStatusFilter button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    filtroEstado = btn.dataset.status || 'todos';
    renderTablaNegocios();
  });
});

// =============================================================================
// MODAL CREAR NUEVO NEGOCIO + EDGE FUNCTION 'crear-negocio'
// =============================================================================
function actualizarVistaPreviaSlug(slugVal) {
  const preview = $('#slugUrlPreview');
  if (!preview) return;
  const limpio = normalizarSlug(slugVal);
  preview.textContent = limpio
    ? `URL resultante: index.html?tienda=${limpio}`
    : 'Se autogenera desde el nombre, puedes editarlo manualmente.';
}

function limpiarFormularioCrearNegocio() {
  slugEditadoManualmente = false;
  if ($('#formCrearNegocio')) $('#formCrearNegocio').reset();
  if ($('#negTipo')) $('#negTipo').value = 'general';
  if ($('#negPlan')) $('#negPlan').value = 'basico';
  if ($('#negFechaVencimiento')) $('#negFechaVencimiento').value = '';
  if ($('#crearNegocioError')) {
    $('#crearNegocioError').textContent = '';
    $('#crearNegocioError').classList.add('d-none');
  }
  if ($('#negPassword')) $('#negPassword').type = 'text';
  if ($('#iconTogglePassword')) $('#iconTogglePassword').className = 'bi bi-eye-slash';
  actualizarVistaPreviaSlug('');
}

if ($('#btnAbrirCrearNegocio')) {
  $('#btnAbrirCrearNegocio').addEventListener('click', () => {
    limpiarFormularioCrearNegocio();
    const modalEl = $('#modalCrearNegocio');
    if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  });
}

if ($('#negNombre')) {
  $('#negNombre').addEventListener('input', (e) => {
    if (!slugEditadoManualmente && $('#negSlug')) {
      const generado = normalizarSlug(e.target.value);
      $('#negSlug').value = generado;
      actualizarVistaPreviaSlug(generado);
    }
  });
}

if ($('#negSlug')) {
  $('#negSlug').addEventListener('input', (e) => {
    const val = e.target.value;
    slugEditadoManualmente = val.trim().length > 0;
    const limpioEscritura = sanitizarSlugEnEscritura(val);
    if (limpioEscritura !== val) {
      e.target.value = limpioEscritura;
    }
    actualizarVistaPreviaSlug(e.target.value);
  });

  $('#negSlug').addEventListener('blur', (e) => {
    const finalSlug = normalizarSlug(e.target.value);
    e.target.value = finalSlug;
    actualizarVistaPreviaSlug(finalSlug);
  });
}

/** Restringe un campo a solo dígitos (0-9), bloqueando espacios/letras al escribir y limpiando al pegar. */
function vincularSoloDigitos(selector, maxLen = 15) {
  const el = $(selector);
  if (!el) return;

  const limpiar = () => {
    const raw = String(el.value || '');
    const clean = raw.replace(/\D/g, '').slice(0, maxLen);
    if (clean === raw) return;

    let nextPos = clean.length;
    try {
      if (typeof el.selectionStart === 'number') {
        const digitosAntes = raw.slice(0, el.selectionStart).replace(/\D/g, '').length;
        nextPos = Math.min(digitosAntes, clean.length);
      }
    } catch (_) {}

    el.value = clean;
    try {
      if (document.activeElement === el && typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(nextPos, nextPos);
      }
    } catch (_) {}
  };

  el.addEventListener('beforeinput', (e) => {
    if (
      (e.inputType === 'insertText' || e.inputType === 'insertCompositionText') &&
      typeof e.data === 'string' &&
      /\D/.test(e.data) &&
      e.data.replace(/\D/g, '') === ''
    ) {
      e.preventDefault();
    }
  });

  ['input', 'change', 'blur'].forEach(evt => el.addEventListener(evt, limpiar));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') limpiar();
  });
}

vincularSoloDigitos('#negWhatsapp', 15);
vincularSoloDigitos('#editNegWhatsapp', 15);
vincularSoloDigitos('#editPagoYapeNum', 15);
vincularSoloDigitos('#editPagoPlinNum', 15);
vincularSoloDigitos('#editPagoBcpCci', 20);
vincularSoloDigitos('#editPagoBbvaCci', 20);

if ($('#btnGenerarPassword')) {
  $('#btnGenerarPassword').addEventListener('click', () => {
    if ($('#negPassword')) {
      $('#negPassword').value = generarPasswordSegura(14);
      $('#negPassword').type = 'text';
    }
    if ($('#iconTogglePassword')) {
      $('#iconTogglePassword').className = 'bi bi-eye-slash';
    }
  });
}

if ($('#btnTogglePassword')) {
  $('#btnTogglePassword').addEventListener('click', () => {
    const input = $('#negPassword');
    const icon = $('#iconTogglePassword');
    if (!input) return;
    const mostrar = input.type === 'password';
    input.type = mostrar ? 'text' : 'password';
    if (icon) icon.className = mostrar ? 'bi bi-eye-slash' : 'bi bi-eye';
  });
}

function mostrarResumenCredenciales({ nombre, slug, whatsapp, email, password }) {
  const adminUrl = construirUrlRelativa('admin.html');
  const tiendaUrl = construirUrlRelativa(`index.html?tienda=${encodeURIComponent(slug)}`);

  ultimasCredenciales = {
    nombre,
    slug,
    whatsapp: String(whatsapp || '').replace(/\D/g, ''),
    email,
    password,
    adminUrl,
    tiendaUrl
  };

  if ($('#credNegocioNombre')) $('#credNegocioNombre').textContent = nombre;
  if ($('#credAdminUrl')) $('#credAdminUrl').textContent = adminUrl;
  if ($('#credTiendaUrl')) $('#credTiendaUrl').textContent = tiendaUrl;
  if ($('#credEmail')) $('#credEmail').textContent = email;
  if ($('#credPassword')) $('#credPassword').textContent = password;

  const btnWa = $('#btnEnviarWhatsAppDirecto');
  if (btnWa) {
    if (ultimasCredenciales.whatsapp) {
      btnWa.href = `https://wa.me/${ultimasCredenciales.whatsapp}?text=${encodeURIComponent(construirTextoWhatsAppCredenciales(ultimasCredenciales))}`;
      btnWa.classList.remove('d-none');
    } else {
      btnWa.removeAttribute('href');
      btnWa.classList.add('d-none');
    }
  }

  const modalEl = $('#modalCredencialesCreadas');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
}

if ($('#modalCredencialesCreadas')) {
  $('#modalCredencialesCreadas').addEventListener('hidden.bs.modal', limpiarCredencialesTemporales);
}

function construirTextoWhatsAppCredenciales(creds) {
  return [
    `¡Hola! Tu tienda *${creds.nombre}* ya está activa en la plataforma:`,
    '',
    `🔐 *Panel Administrativo:* ${creds.adminUrl}`,
    `🛍️ *Tu Tienda Pública:* ${creds.tiendaUrl}`,
    `📧 *Correo:* ${creds.email}`,
    `🔑 *Contraseña temporal:* ${creds.password}`,
    '',
    'Te recomendamos cambiar o guardar tu contraseña al ingresar.'
  ].join('\n');
}

if ($('#btnCopiarWhatsAppCreds')) {
  $('#btnCopiarWhatsAppCreds').addEventListener('click', () => {
    if (!ultimasCredenciales) return;
    copiarAlPortapapeles(
      construirTextoWhatsAppCredenciales(ultimasCredenciales),
      'Credenciales listas para pegar en WhatsApp ✅'
    );
  });
}

async function parsearRespuestaEdge(resp) {
  const rawText = await resp.text();
  let resJson = {};
  if (rawText) {
    try {
      resJson = JSON.parse(rawText);
    } catch (_) {
      resJson = {};
    }
  }

  if (!resp.ok) {
    const errPrincipal = resJson?.error || resJson?.message || resJson?.msg || rawText.trim();
    const detalleExtra = resJson?.postgres_error || resJson?.detail || '';
    const mensajeFinal = errPrincipal
      ? (detalleExtra && !String(errPrincipal).includes(detalleExtra)
          ? `${errPrincipal} (${detalleExtra})`
          : String(errPrincipal))
      : `HTTP ${resp.status}`;
    throw new Error(mensajeFinal);
  }

  return resJson;
}

if ($('#formCrearNegocio')) {
  $('#formCrearNegocio').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (creacionEnCurso || !supabaseClient) return;

    const errEl = $('#crearNegocioError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }

    const nombre_negocio = ($('#negNombre')?.value || '').trim();
    const slug = normalizarSlug($('#negSlug')?.value || '');
    const tipo_negocio = ($('#negTipo')?.value || 'general').trim().toLowerCase();
    const rawPlan = ($('#negPlan')?.value || 'basico').trim().toLowerCase();
    const plan = Object.prototype.hasOwnProperty.call(PLANES_NEGOCIO, rawPlan) ? rawPlan : 'basico';
    const fecha_vencimiento_plan = ($('#negFechaVencimiento')?.value || '').trim() || null;
    const whatsapp = ($('#negWhatsapp')?.value || '').replace(/\D/g, '');
    const email_dueno = ($('#negEmailDueno')?.value || '').trim().toLowerCase();
    const password = $('#negPassword')?.value || '';

    if (
      !nombre_negocio ||
      nombre_negocio.length > 100 ||
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ||
      slug.length < 3 ||
      slug.length > 40 ||
      (whatsapp && !/^\d{9,15}$/.test(whatsapp)) ||
      !email_dueno ||
      password.length < 12 ||
      password.length > 72
    ) {
      if (errEl) {
        errEl.textContent = 'Verifica nombre (máx. 100), slug (3-40 caracteres), WhatsApp (9-15 dígitos opcional), correo y contraseña (12 a 72 caracteres).';
        errEl.classList.remove('d-none');
      }
      return;
    }

    creacionEnCurso = true;
    const btn = $('#btnSubmitCrearNegocio');
    const spinner = $('#spinnerCrearNegocio');
    const txtBtn = $('#txtBtnCrearNegocio');
    if (btn) btn.disabled = true;
    if (spinner) spinner.classList.remove('d-none');
    if (txtBtn) txtBtn.textContent = 'Creando negocio...';

    try {
      const { data: { session }, error: sessError } = await supabaseClient.auth.getSession();
      if (sessError || !session || !session.access_token) {
        throw new Error('Sesión no válida o expirada. Vuelve a iniciar sesión.');
      }

      const baseUrl = String(window.SUPABASE_URL || '').replace(/\/+$/, '');
      const resp = await fetchConTimeout(`${baseUrl}/functions/v1/crear-negocio`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': window.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({
          nombre_negocio,
          slug,
          tipo_negocio,
          plan,
          fecha_vencimiento_plan,
          whatsapp: whatsapp || null,
          email_dueno,
          password
        })
      }, 15000);

      const resJson = await parsearRespuestaEdge(resp);

      const modalCrearEl = $('#modalCrearNegocio');
      if (modalCrearEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        const inst = bootstrap.Modal.getInstance(modalCrearEl) || bootstrap.Modal.getOrCreateInstance(modalCrearEl);
        inst.hide();
      }

      toast(`Negocio "${nombre_negocio}" creado con éxito ✅`, 'success');
      await cargarNegocios();

      mostrarResumenCredenciales({
        nombre: (resJson.negocio && resJson.negocio.nombre) || nombre_negocio,
        slug: (resJson.negocio && resJson.negocio.slug) || slug,
        whatsapp: (resJson.negocio && resJson.negocio.whatsapp) || whatsapp,
        email: email_dueno,
        password
      });
    } catch (err) {
      console.error('Error creando negocio:', err);
      if (errEl) {
        errEl.textContent = err?.message || 'Ocurrió un error al crear el negocio.';
        errEl.classList.remove('d-none');
      }
    } finally {
      creacionEnCurso = false;
      if (btn) btn.disabled = false;
      if (spinner) spinner.classList.add('d-none');
      if (txtBtn) txtBtn.innerHTML = '<i class="bi bi-check2-circle me-1"></i> Dar de Alta Negocio';
    }
  });
}

// =============================================================================
// MODAL EDITAR IDENTIDAD, PLAN Y DATOS DEL NEGOCIO
// =============================================================================
function actualizarPreviewImagenEditor(inputSel, wrapSel, imgSel, validadorFn = esUrlHttpValida) {
  const raw = String($(inputSel)?.value || '').trim();
  const wrap = $(wrapSel);
  const img = $(imgSel);
  if (!wrap || !img) return;

  if (raw && validadorFn(raw)) {
    img.src = raw;
    img.onerror = () => wrap.classList.add('d-none');
    wrap.classList.remove('d-none');
  } else {
    img.src = '';
    wrap.classList.add('d-none');
  }
}

function sincronizarControlesColorEditor() {
  const activar = Boolean($('#editActivarColores')?.checked);
  const pickersWrap = $('#editColoresPickers');
  const pInput = $('#editColorPrimario');
  const sInput = $('#editColorSecundario');
  const pCode = $('#editColorPrimarioCode');
  const sCode = $('#editColorSecundarioCode');

  if (pInput) pInput.disabled = !activar;
  if (sInput) sInput.disabled = !activar;
  if (pickersWrap) pickersWrap.style.opacity = activar ? '1' : '0.5';

  if (pCode && pInput) pCode.textContent = activar ? pInput.value.toUpperCase() : 'Plantilla';
  if (sCode && sInput) sCode.textContent = activar ? sInput.value.toUpperCase() : 'Plantilla';
}

function renderPreviewLogoStudioEditor() {
  const box = $('#logoStudioPreviewBox');
  if (!box || !window.LogoStudio) return;
  const nombre = String($('#editNegNombre')?.value || 'Mi Tienda').trim();
  const tipo = String($('#editNegTipo')?.value || 'general').trim().toLowerCase();
  const estilo = String($('#editLogoEstilo')?.value || 'minimalista').trim();
  const iniciales = String($('#editLogoIniciales')?.value || '').trim().toUpperCase();
  const usarCustom = Boolean($('#editActivarColores')?.checked);
  const cp = usarCustom ? String($('#editColorPrimario')?.value || '') : '';
  const cs = usarCustom ? String($('#editColorSecundario')?.value || '') : '';

  const svg = window.LogoStudio.renderSvgMarkup({
    nombre,
    tipo_negocio: tipo,
    estilo,
    iniciales,
    color_primario: cp || undefined,
    color_secundario: cs || undefined
  });
  box.innerHTML = svg;
  const svgEl = box.querySelector('svg');
  if (svgEl) {
    svgEl.setAttribute('width', '100%');
    svgEl.setAttribute('height', '100%');
    svgEl.style.display = 'block';
  }
}

async function generarYSubirLogoPng(opts) {
  if (!window.LogoStudio || !supabaseClient) {
    throw new Error('Módulo LogoStudio no disponible.');
  }
  const resPng = await window.LogoStudio.renderToPngBlob(opts, 512);
  try {
    const negId = String(opts.negocio_id || '').trim();
    const path = `${negId}/logo-${Date.now()}.png`;
    const { error: upErr } = await supabaseClient.storage
      .from('negocios-media')
      .upload(path, resPng.blob, {
        contentType: 'image/png',
        cacheControl: '3600',
        upsert: false
      });
    if (upErr) throw upErr;
    const { data: pub } = supabaseClient.storage.from('negocios-media').getPublicUrl(path);
    return pub.publicUrl;
  } finally {
    if (resPng?.previewUrl) {
      try { URL.revokeObjectURL(resPng.previewUrl); } catch (_) {}
    }
  }
}

function extraerUrlMapsDeTexto(rawVal) {
  let raw = String(rawVal || '').trim();
  if (!raw) return null;
  const m = raw.match(/<iframe[^>]+src\s*=\s*["']([^"']+)["']/i);
  if (m && m[1]) raw = m[1].trim();
  return raw || null;
}

async function cargarPagosEnModalEditor(negId) {
  const badge = $('#editPagosStatusBadge');
  if (badge) badge.textContent = 'Cargando...';
  ['#editPagoTitular', '#editPagoYapeNum', '#editPagoPlinNum', '#editPagoYapeQr', '#editPagoBcpCta', '#editPagoBcpCci', '#editPagoBbvaCta', '#editPagoBbvaCci']
    .forEach(sel => { if ($(sel)) $(sel).value = ''; });

  if (!supabaseClient || !negId) return;
  const { data, error } = await supabaseClient
    .from('negocios_pagos')
    .select('*')
    .eq('negocio_id', negId)
    .maybeSingle();

  if (String($('#editNegId')?.value || '') !== String(negId)) return;

  if (error) {
    if (badge) badge.textContent = 'Error cargando pagos';
    return;
  }

  if (data) {
    if ($('#editPagoTitular')) $('#editPagoTitular').value = data.pago_titular_nombre || '';
    if ($('#editPagoYapeNum')) $('#editPagoYapeNum').value = data.pago_yape_numero || '';
    if ($('#editPagoPlinNum')) $('#editPagoPlinNum').value = data.pago_plin_numero || '';
    if ($('#editPagoYapeQr')) $('#editPagoYapeQr').value = data.pago_yape_qr_url || '';
    if ($('#editPagoBcpCta')) $('#editPagoBcpCta').value = data.pago_banco_bcp_cuenta || '';
    if ($('#editPagoBcpCci')) $('#editPagoBcpCci').value = data.pago_banco_bcp_cci || '';
    if ($('#editPagoBbvaCta')) $('#editPagoBbvaCta').value = data.pago_banco_bbva_cuenta || '';
    if ($('#editPagoBbvaCci')) $('#editPagoBbvaCci').value = data.pago_banco_bbva_cci || '';
    if (badge) badge.textContent = 'Configurado';
  } else {
    if (badge) badge.textContent = 'Sin métodos configurados';
  }
}

function abrirModalEditarNegocio(negocioId) {
  const n = allNegocios.find(item => String(item.id) === String(negocioId));
  if (!n) return;

  const gob = obtenerGobiernoNegocio(n);

  if ($('#editarNegocioError')) {
    $('#editarNegocioError').textContent = '';
    $('#editarNegocioError').classList.add('d-none');
  }

  const firstTabBtn = $('#editNegTabs button[data-bs-target="#tabEditIdentidad"]');
  if (firstTabBtn && typeof bootstrap !== 'undefined' && bootstrap.Tab) {
    bootstrap.Tab.getOrCreateInstance(firstTabBtn).show();
  }

  if ($('#editNegId')) $('#editNegId').value = n.id;
  if ($('#editNegSlugBadge')) $('#editNegSlugBadge').textContent = `?tienda=${n.slug || ''}`;
  if ($('#editNegNombre')) $('#editNegNombre').value = n.nombre || '';
  if ($('#editNegWhatsapp')) $('#editNegWhatsapp').value = String(n.whatsapp || '').replace(/\D/g, '').slice(0, 15);
  if ($('#editNegEmailContacto')) $('#editNegEmailContacto').value = n.email_contacto || '';
  if ($('#editNegTipo')) {
    $('#editNegTipo').value = Object.prototype.hasOwnProperty.call(GIROS_NEGOCIO, n.tipo_negocio)
      ? n.tipo_negocio
      : 'general';
  }
  if ($('#editNegPlan')) {
    $('#editNegPlan').value = Object.prototype.hasOwnProperty.call(PLANES_NEGOCIO, gob.plan)
      ? gob.plan
      : 'basico';
  }
  if ($('#editNegFechaVencimiento')) {
    $('#editNegFechaVencimiento').value = gob.fecha_vencimiento_plan ? String(gob.fecha_vencimiento_plan).slice(0, 10) : '';
  }
  if ($('#editNegMotivoSuspension')) {
    $('#editNegMotivoSuspension').value = gob.motivo_suspension || '';
  }
  if ($('#editLogoUrl')) $('#editLogoUrl').value = n.logo_url || '';
  if ($('#editLogoIniciales')) $('#editLogoIniciales').value = '';
  if ($('#editHeroImagenFile')) $('#editHeroImagenFile').value = '';
  if ($('#editHeroImagenUrl')) $('#editHeroImagenUrl').value = n.hero_imagen_url || '';
  if ($('#editHeroTituloCustom')) $('#editHeroTituloCustom').value = n.hero_titulo_custom || '';
  if ($('#editHeroSubtituloCustom')) $('#editHeroSubtituloCustom').value = n.hero_subtitulo_custom || '';
  if ($('#editHeroFoco')) $('#editHeroFoco').value = n.hero_foco || 'center';
  const ov = Number(n.hero_overlay ?? 40);
  if ($('#editHeroOverlay')) $('#editHeroOverlay').value = String(Number.isFinite(ov) ? ov : 40);
  if ($('#editHeroOverlayVal')) $('#editHeroOverlayVal').textContent = `${Number.isFinite(ov) ? ov : 40}%`;
  if ($('#editDireccion')) $('#editDireccion').value = n.direccion || '';
  if ($('#editGoogleMapsUrl')) $('#editGoogleMapsUrl').value = n.google_maps_url || '';

  const tieneColoresGuardados = esHexValido(n.color_primario) || esHexValido(n.color_secundario);
  if ($('#editActivarColores')) $('#editActivarColores').checked = tieneColoresGuardados;
  if ($('#editColorPrimario')) {
    $('#editColorPrimario').value = esHexValido(n.color_primario) ? n.color_primario : '#1B4D3E';
  }
  if ($('#editColorSecundario')) {
    $('#editColorSecundario').value = esHexValido(n.color_secundario) ? n.color_secundario : '#D9822B';
  }

  actualizarPreviewImagenEditor('#editLogoUrl', '#editLogoPreviewWrap', '#editLogoPreview');
  actualizarPreviewImagenEditor('#editHeroImagenUrl', '#editHeroPreviewWrap', '#editHeroPreview', (u) => esUrlBucketNegociosMediaSuperadmin(u, n.id));
  sincronizarControlesColorEditor();
  renderPreviewLogoStudioEditor();
  cargarPagosEnModalEditor(n.id);

  const modalEl = $('#modalEditarNegocio');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
}

if ($('#editLogoUrl')) {
  $('#editLogoUrl').addEventListener('input', () => actualizarPreviewImagenEditor('#editLogoUrl', '#editLogoPreviewWrap', '#editLogoPreview'));
}
if ($('#btnLimpiarLogoUrl')) {
  $('#btnLimpiarLogoUrl').addEventListener('click', () => {
    if ($('#editLogoUrl')) $('#editLogoUrl').value = '';
    actualizarPreviewImagenEditor('#editLogoUrl', '#editLogoPreviewWrap', '#editLogoPreview');
  });
}
if ($('#editHeroImagenUrl')) {
  $('#editHeroImagenUrl').addEventListener('input', () => {
    const negId = String($('#editNegId')?.value || '').trim() || null;
    actualizarPreviewImagenEditor('#editHeroImagenUrl', '#editHeroPreviewWrap', '#editHeroPreview', (u) => esUrlBucketNegociosMediaSuperadmin(u, negId));
  });
}
if ($('#btnLimpiarHeroUrl')) {
  $('#btnLimpiarHeroUrl').addEventListener('click', () => {
    if ($('#editHeroImagenUrl')) $('#editHeroImagenUrl').value = '';
    actualizarPreviewImagenEditor('#editHeroImagenUrl', '#editHeroPreviewWrap', '#editHeroPreview');
  });
}
if ($('#editActivarColores')) {
  $('#editActivarColores').addEventListener('change', () => {
    sincronizarControlesColorEditor();
    renderPreviewLogoStudioEditor();
  });
}
if ($('#editColorPrimario')) {
  $('#editColorPrimario').addEventListener('input', () => {
    sincronizarControlesColorEditor();
    renderPreviewLogoStudioEditor();
  });
}
if ($('#editColorSecundario')) {
  $('#editColorSecundario').addEventListener('input', () => {
    sincronizarControlesColorEditor();
    renderPreviewLogoStudioEditor();
  });
}
['#editNegNombre', '#editNegTipo', '#editLogoEstilo', '#editLogoIniciales'].forEach(sel => {
  const el = $(sel);
  if (el) {
    el.addEventListener('input', renderPreviewLogoStudioEditor);
    el.addEventListener('change', renderPreviewLogoStudioEditor);
  }
});
if ($('#editHeroOverlay')) {
  $('#editHeroOverlay').addEventListener('input', (e) => {
    if ($('#editHeroOverlayVal')) $('#editHeroOverlayVal').textContent = `${e.target.value}%`;
  });
}

if ($('#btnGenerarSubirLogo')) {
  $('#btnGenerarSubirLogo').addEventListener('click', async () => {
    const negId = String($('#editNegId')?.value || '').trim();
    if (!negId) return;
    const btn = $('#btnGenerarSubirLogo');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Generando PNG...';
    try {
      const usarCustom = Boolean($('#editActivarColores')?.checked);
      const urlLogo = await generarYSubirLogoPng({
        negocio_id: negId,
        nombre: String($('#editNegNombre')?.value || 'Mi Tienda').trim(),
        tipo_negocio: String($('#editNegTipo')?.value || 'general').trim().toLowerCase(),
        estilo: String($('#editLogoEstilo')?.value || 'minimalista').trim(),
        iniciales: String($('#editLogoIniciales')?.value || '').trim().toUpperCase(),
        color_primario: usarCustom ? $('#editColorPrimario')?.value : undefined,
        color_secundario: usarCustom ? $('#editColorSecundario')?.value : undefined
      });
      if ($('#editLogoUrl')) $('#editLogoUrl').value = urlLogo;
      actualizarPreviewImagenEditor('#editLogoUrl', '#editLogoPreviewWrap', '#editLogoPreview');
      toast('Logo PNG 512×512 generado y subido. Pulsa "Guardar Todo" para publicarlo ✅', 'success');
    } catch (err) {
      toast('Error generando logo: ' + (err?.message || 'Desconocido'), 'danger');
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  });
}

if ($('#btnSubirPortadaSuperadmin')) {
  $('#btnSubirPortadaSuperadmin').addEventListener('click', async () => {
    const negId = String($('#editNegId')?.value || '').trim();
    const file = $('#editHeroImagenFile')?.files?.[0];
    if (!negId) return;
    if (!file) return toast('Selecciona primero una imagen JPG, PNG o WebP.', 'warning');
    if (!window.ImageCompressor) return toast('No se cargó ImageCompressor.', 'danger');

    const btn = $('#btnSubirPortadaSuperadmin');
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Optimizando...';
    try {
      const proc = await window.ImageCompressor.compressToWebp(file, {
        maxWidth: 1600,
        maxHeight: 1600,
        targetMaxBytes: 153600,
        maxInputBytes: 10 * 1024 * 1024
      });
      try {
        const path = `${negId}/portada-${Date.now()}.${proc.ext}`;
        const { error: upErr } = await supabaseClient.storage
          .from('negocios-media')
          .upload(path, proc.blob, { contentType: proc.mime, cacheControl: '3600', upsert: false });
        if (upErr) throw upErr;
        const { data: pub } = supabaseClient.storage.from('negocios-media').getPublicUrl(path);
        if ($('#editHeroImagenUrl')) $('#editHeroImagenUrl').value = pub.publicUrl;
        actualizarPreviewImagenEditor('#editHeroImagenUrl', '#editHeroPreviewWrap', '#editHeroPreview', (u) => esUrlBucketNegociosMediaSuperadmin(u, negId));
        toast('Portada optimizada a WebP y subida. Pulsa "Guardar Todo" para aplicar ✅', 'success');
      } finally {
        window.ImageCompressor.revokePreview(proc);
      }
    } catch (err) {
      toast('Error subiendo portada: ' + (err?.message || 'Desconocido'), 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
}

if ($('#formEditarNegocio')) {
  $('#formEditarNegocio').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (edicionEnCurso || !supabaseClient) return;

    const errEl = $('#editarNegocioError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }

    const negId = String($('#editNegId')?.value || '').trim();
    const nombre = String($('#editNegNombre')?.value || '').trim();
    const whatsappClean = String($('#editNegWhatsapp')?.value || '').replace(/\D/g, '') || '';
    const email_contacto = String($('#editNegEmailContacto')?.value || '').trim() || null;
    const rawTipo = String($('#editNegTipo')?.value || 'general').trim().toLowerCase();
    const tipo_negocio = Object.prototype.hasOwnProperty.call(GIROS_NEGOCIO, rawTipo) ? rawTipo : 'general';
    const rawPlan = String($('#editNegPlan')?.value || 'basico').trim().toLowerCase();
    const plan = Object.prototype.hasOwnProperty.call(PLANES_NEGOCIO, rawPlan) ? rawPlan : 'basico';
    const fecha_vencimiento_plan = String($('#editNegFechaVencimiento')?.value || '').trim() || null;
    const motivo_suspension = String($('#editNegMotivoSuspension')?.value || '').trim() || null;
    const logo_url = String($('#editLogoUrl')?.value || '').trim() || null;
    const hero_imagen_url = String($('#editHeroImagenUrl')?.value || '').trim() || null;
    const hero_titulo_custom = String($('#editHeroTituloCustom')?.value || '').trim() || null;
    const hero_subtitulo_custom = String($('#editHeroSubtituloCustom')?.value || '').trim() || null;
    const hero_foco = String($('#editHeroFoco')?.value || 'center').trim();
    const hero_overlay = Number($('#editHeroOverlay')?.value ?? 40);
    const direccion = String($('#editDireccion')?.value || '').trim() || null;
    const google_maps_url = extraerUrlMapsDeTexto($('#editGoogleMapsUrl')?.value);

    const failEdit = (msg) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('d-none');
      }
    };

    if (!negId || !nombre || nombre.length > 100) return failEdit('El nombre del negocio es obligatorio (máx. 100 caracteres).');
    if (!/^\d{9,15}$/.test(whatsappClean)) return failEdit('El WhatsApp debe tener entre 9 y 15 dígitos.');
    if (logo_url && !esUrlHttpValida(logo_url)) return failEdit('La URL del logo debe comenzar con https:// (máx. 500 caracteres).');
    if (hero_imagen_url && !esUrlBucketNegociosMediaSuperadmin(hero_imagen_url, negId)) {
      return failEdit('La URL de portada debe pertenecer al bucket negocios-media de este negocio.');
    }

    const usarColoresCustom = Boolean($('#editActivarColores')?.checked);
    const color_primario = usarColoresCustom ? String($('#editColorPrimario')?.value || '').trim() || null : null;
    const color_secundario = usarColoresCustom ? String($('#editColorSecundario')?.value || '').trim() || null : null;

    const pagosPayload = {
      pago_titular_nombre: String($('#editPagoTitular')?.value || '').trim() || null,
      pago_yape_numero: String($('#editPagoYapeNum')?.value || '').replace(/\D/g, '') || null,
      pago_plin_numero: String($('#editPagoPlinNum')?.value || '').replace(/\D/g, '') || null,
      pago_yape_qr_url: String($('#editPagoYapeQr')?.value || '').trim() || null,
      pago_banco_bcp_cuenta: String($('#editPagoBcpCta')?.value || '').trim() || null,
      pago_banco_bcp_cci: String($('#editPagoBcpCci')?.value || '').replace(/\D/g, '') || null,
      pago_banco_bbva_cuenta: String($('#editPagoBbvaCta')?.value || '').trim() || null,
      pago_banco_bbva_cci: String($('#editPagoBbvaCci')?.value || '').replace(/\D/g, '') || null
    };

    edicionEnCurso = true;
    const btn = $('#btnSubmitEditarNegocio');
    const spinner = $('#spinnerEditarNegocio');
    const txtBtn = $('#txtBtnEditarNegocio');
    if (btn) btn.disabled = true;
    if (spinner) spinner.classList.remove('d-none');
    if (txtBtn) txtBtn.textContent = 'Guardando...';

    try {
      const { data: resGuardado, error: rpcErr } = await supabaseClient.rpc('superadmin_guardar_negocio_completo', {
        p_negocio_id: negId,
        p_payload: {
          datos: {
            nombre,
            whatsapp: whatsappClean,
            email_contacto,
            tipo_negocio,
            direccion,
            google_maps_url,
            logo_url,
            hero_imagen_url,
            hero_titulo_custom,
            hero_subtitulo_custom,
            hero_foco,
            hero_overlay,
            color_primario,
            color_secundario
          },
          gobierno: {
            plan,
            fecha_vencimiento_plan,
            motivo_suspension
          },
          pagos: pagosPayload
        }
      });

      if (rpcErr || !resGuardado?.ok) {
        throw rpcErr || new Error('No se pudieron guardar los cambios en Supabase.');
      }

      const modalEl = $('#modalEditarNegocio');
      if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        const inst = bootstrap.Modal.getInstance(modalEl) || bootstrap.Modal.getOrCreateInstance(modalEl);
        inst.hide();
      }

      toast(`Negocio "${nombre}" actualizado atómicamente ✅`, 'success');
      await cargarNegocios();
    } catch (err) {
      console.error('Error actualizando negocio:', err);
      failEdit(err?.message || 'Error al guardar los cambios.');
    } finally {
      edicionEnCurso = false;
      if (btn) btn.disabled = false;
      if (spinner) spinner.classList.add('d-none');
      if (txtBtn) txtBtn.innerHTML = '<i class="bi bi-save me-1"></i> Guardar Todo';
    }
  });
}

// =============================================================================
// MODAL ELIMINACIÓN EN DOS PASOS (SNAPSHOT OBLIGATORIO + EDGE FUNCTION)
// =============================================================================
function actualizarEstadoBotonesEliminar() {
  const negId = String($('#deleteNegId')?.value || '').trim();
  const expectedSlug = String($('#deleteNegSlugEsperado')?.value || '').trim();
  const typedSlug = String($('#deleteConfirmSlugInput')?.value || '').trim();
  const backupOk = Boolean(
    deleteSnapshotState &&
    deleteSnapshotState.negocioId === negId &&
    deleteSnapshotState.snapshotToken
  );

  if ($('#deleteConfirmBackupCheck')) {
    $('#deleteConfirmBackupCheck').disabled = !backupOk || eliminacionEnCurso;
  }
  if ($('#deleteConfirmSlugInput')) {
    $('#deleteConfirmSlugInput').disabled = !backupOk || eliminacionEnCurso;
  }

  const checkConfirmado = Boolean($('#deleteConfirmBackupCheck')?.checked);
  const slugValido = Boolean(expectedSlug && typedSlug === expectedSlug);

  if ($('#btnConfirmarEliminarNegocio')) {
    $('#btnConfirmarEliminarNegocio').disabled = !(backupOk && checkConfirmado && slugValido) || eliminacionEnCurso;
  }
}

function abrirModalEliminarNegocio(negocioId) {
  const n = allNegocios.find(item => String(item.id) === String(negocioId));
  if (!n) return;

  deleteSnapshotState = null;

  if ($('#eliminarNegocioError')) {
    $('#eliminarNegocioError').textContent = '';
    $('#eliminarNegocioError').classList.add('d-none');
  }
  if ($('#deleteRespaldoEstado')) {
    $('#deleteRespaldoEstado').textContent = '';
    $('#deleteRespaldoEstado').classList.add('d-none');
  }
  if ($('#deleteNegId')) $('#deleteNegId').value = n.id || '';
  if ($('#deleteNegSlugEsperado')) $('#deleteNegSlugEsperado').value = n.slug || '';
  if ($('#deleteNegNombreDisplay')) $('#deleteNegNombreDisplay').textContent = n.nombre || '';
  if ($('#deleteSlugTarget')) $('#deleteSlugTarget').textContent = n.slug || '';
  if ($('#deleteEncryptCheck')) $('#deleteEncryptCheck').checked = false;
  if ($('#deleteEncryptGroup')) $('#deleteEncryptGroup').classList.add('d-none');
  if ($('#deleteEncryptPassphrase')) $('#deleteEncryptPassphrase').value = '';
  if ($('#deleteConfirmBackupCheck')) $('#deleteConfirmBackupCheck').checked = false;
  if ($('#deleteConfirmSlugInput')) {
    $('#deleteConfirmSlugInput').value = '';
    $('#deleteConfirmSlugInput').placeholder = 'Primero descarga el respaldo en el Paso 1';
  }
  actualizarEstadoBotonesEliminar();

  const modalEl = $('#modalEliminarNegocio');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
}

if ($('#deleteEncryptCheck')) {
  $('#deleteEncryptCheck').addEventListener('change', (e) => {
    const activo = Boolean(e.target.checked);
    if ($('#deleteEncryptGroup')) $('#deleteEncryptGroup').classList.toggle('d-none', !activo);
    if (!activo && $('#deleteEncryptPassphrase')) $('#deleteEncryptPassphrase').value = '';
  });
}

if ($('#deleteConfirmBackupCheck')) {
  $('#deleteConfirmBackupCheck').addEventListener('change', actualizarEstadoBotonesEliminar);
}

if ($('#deleteConfirmSlugInput')) {
  $('#deleteConfirmSlugInput').addEventListener('input', actualizarEstadoBotonesEliminar);
}

if ($('#modalEliminarNegocio')) {
  $('#modalEliminarNegocio').addEventListener('hidden.bs.modal', () => {
    deleteSnapshotState = null;
    if ($('#deleteEncryptPassphrase')) $('#deleteEncryptPassphrase').value = '';
    if ($('#deleteConfirmSlugInput')) $('#deleteConfirmSlugInput').value = '';
    if ($('#deleteConfirmBackupCheck')) $('#deleteConfirmBackupCheck').checked = false;
  });
}

if ($('#btnGenerarRespaldoDelete')) {
  $('#btnGenerarRespaldoDelete').addEventListener('click', async () => {
    if (snapshotEnCurso || eliminacionEnCurso || !supabaseClient) return;

    const errEl = $('#eliminarNegocioError');
    const estadoEl = $('#deleteRespaldoEstado');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }
    if (estadoEl) {
      estadoEl.textContent = '';
      estadoEl.classList.add('d-none');
    }

    const negocio_id = String($('#deleteNegId')?.value || '').trim();
    const expectedSlug = String($('#deleteNegSlugEsperado')?.value || '').trim();
    const usarCifrado = Boolean($('#deleteEncryptCheck')?.checked);
    const passphrase = $('#deleteEncryptPassphrase')?.value || '';

    if (!negocio_id) return;
    if (usarCifrado && passphrase.length < 8) {
      if (errEl) {
        errEl.textContent = 'Para cifrar el respaldo ingresa una frase de paso de al menos 8 caracteres.';
        errEl.classList.remove('d-none');
      }
      return;
    }

    snapshotEnCurso = true;
    const btnSnap = $('#btnGenerarRespaldoDelete');
    const spinner = $('#spinnerSnapshotDelete');
    const txtBtn = $('#txtBtnSnapshotDelete');
    if (btnSnap) btnSnap.disabled = true;
    if (spinner) spinner.classList.remove('d-none');
    if (txtBtn) txtBtn.textContent = 'Generando respaldo...';

    try {
      const { data: { session }, error: sessError } = await supabaseClient.auth.getSession();
      if (sessError || !session || !session.access_token) {
        throw new Error('Sesión no válida o expirada. Vuelve a iniciar sesión.');
      }

      const baseUrl = String(window.SUPABASE_URL || '').replace(/\/+$/, '');
      const resp = await fetchConTimeout(`${baseUrl}/functions/v1/eliminar-negocio`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': window.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ negocio_id, accion: 'snapshot' })
      }, 60000);

      const resJson = await resp.json().catch(() => ({}));
      if (!resp.ok || !resJson.snapshot || !resJson.snapshot_token) {
        throw new Error(resJson.error || `Error del servidor (${resp.status})`);
      }

      const nombreArchivo = await descargarRespaldoSnapshot(
        expectedSlug,
        resJson.snapshot,
        resJson.sha256 || '',
        usarCifrado ? passphrase : ''
      );

      deleteSnapshotState = {
        negocioId: negocio_id,
        slug: expectedSlug,
        snapshotToken: resJson.snapshot_token,
        sha256: resJson.sha256 || ''
      };

      if (estadoEl) {
        estadoEl.textContent = `Respaldo descargado (${nombreArchivo}). SHA-256: ${String(resJson.sha256 || '').slice(0, 16)}...`;
        estadoEl.classList.remove('d-none');
      }
      if ($('#deleteConfirmSlugInput')) {
        $('#deleteConfirmSlugInput').placeholder = 'Escribe el slug exacto para habilitar';
      }
      if ($('#deleteEncryptPassphrase')) $('#deleteEncryptPassphrase').value = '';
      actualizarEstadoBotonesEliminar();
      toast('Respaldo generado y descargado ✅', 'success');
    } catch (err) {
      console.error('Error generando snapshot:', err);
      deleteSnapshotState = null;
      actualizarEstadoBotonesEliminar();
      if (errEl) {
        errEl.textContent = err?.message || 'No se pudo generar el respaldo previo.';
        errEl.classList.remove('d-none');
      }
    } finally {
      snapshotEnCurso = false;
      if (btnSnap) btnSnap.disabled = false;
      if (spinner) spinner.classList.add('d-none');
      if (txtBtn) txtBtn.innerHTML = '<i class="bi bi-download me-1"></i> Generar y descargar respaldo';
    }
  });
}

if ($('#formEliminarNegocio')) {
  $('#formEliminarNegocio').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (eliminacionEnCurso || snapshotEnCurso || !supabaseClient) return;

    const errEl = $('#eliminarNegocioError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }

    const negocio_id = String($('#deleteNegId')?.value || '').trim();
    const expectedSlug = String($('#deleteNegSlugEsperado')?.value || '').trim();
    const typedSlug = String($('#deleteConfirmSlugInput')?.value || '').trim();
    const checkConfirmado = Boolean($('#deleteConfirmBackupCheck')?.checked);

    if (!deleteSnapshotState || deleteSnapshotState.negocioId !== negocio_id || !deleteSnapshotState.snapshotToken) {
      if (errEl) {
        errEl.textContent = 'Primero debes generar y descargar el respaldo en el Paso 1.';
        errEl.classList.remove('d-none');
      }
      return;
    }

    if (!checkConfirmado || !expectedSlug || typedSlug !== expectedSlug) {
      if (errEl) {
        errEl.textContent = `Marca la confirmación de respaldo y escribe exactamente "${expectedSlug}".`;
        errEl.classList.remove('d-none');
      }
      return;
    }

    eliminacionEnCurso = true;
    actualizarEstadoBotonesEliminar();
    const spinner = $('#spinnerEliminarNegocio');
    const txtBtn = $('#txtBtnEliminarNegocio');
    if (spinner) spinner.classList.remove('d-none');
    if (txtBtn) txtBtn.textContent = 'Eliminando...';

    try {
      const { data: { session }, error: sessError } = await supabaseClient.auth.getSession();
      if (sessError || !session || !session.access_token) {
        throw new Error('Sesión no válida o expirada. Vuelve a iniciar sesión.');
      }

      const baseUrl = String(window.SUPABASE_URL || '').replace(/\/+$/, '');
      const resp = await fetchConTimeout(`${baseUrl}/functions/v1/eliminar-negocio`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': window.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({
          negocio_id,
          accion: 'eliminar',
          confirmar_slug: typedSlug,
          snapshot_token: deleteSnapshotState.snapshotToken
        })
      }, 60000);

      const resJson = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resJson.error || `Error del servidor (${resp.status})`);
      }

      deleteSnapshotState = null;

      const modalEl = $('#modalEliminarNegocio');
      if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        const inst = bootstrap.Modal.getInstance(modalEl) || bootstrap.Modal.getOrCreateInstance(modalEl);
        inst.hide();
      }

      toast(`Negocio "${expectedSlug}" eliminado permanentemente ✅`, 'success');
      if (resJson.warning) {
        toast(resJson.warning, 'warning');
      }
      await cargarNegocios();
    } catch (err) {
      console.error('Error eliminando negocio:', err);
      if (errEl) {
        errEl.textContent = err?.message || 'No se pudo eliminar el negocio.';
        errEl.classList.remove('d-none');
      }
    } finally {
      eliminacionEnCurso = false;
      if (spinner) spinner.classList.add('d-none');
      if (txtBtn) txtBtn.innerHTML = '<i class="bi bi-trash3-fill me-1"></i> Eliminar Permanentemente';
      actualizarEstadoBotonesEliminar();
    }
  });
}

// =============================================================================
// ASISTENTE IA DEL SÚPER ADMIN (AUTOMATIZACIÓN DE TIENDAS, LOGOS Y CATÁLOGOS)
// =============================================================================
let iaHistorialChat = [];
let iaConsultaEnCurso = false;

function formatearTextoChatIASeguro(texto) {
  return esc(String(texto || ''))
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<code class="px-1 rounded bg-light text-dark border">$1</code>');
}

function agregarBurbujaChatIA(role, texto, acciones = []) {
  const box = $('#iaChatMessages');
  if (!box) return;
  const wrap = document.createElement('div');
  const isUser = role === 'user';
  wrap.className = isUser
    ? 'align-self-end bg-success text-white rounded-3 px-3 py-2 shadow-sm small'
    : 'align-self-start bg-white border rounded-3 px-3 py-2 shadow-sm small';
  wrap.style.maxWidth = '88%';

  if (!isUser && Array.isArray(acciones) && acciones.length) {
    const chipsHtml = acciones.map(a => `<span class="badge bg-primary-subtle text-primary border border-primary-subtle me-1 mb-1"><i class="bi bi-gear-fill me-1"></i>${esc(a)}</span>`).join('');
    const headerDiv = document.createElement('div');
    headerDiv.className = 'mb-1';
    headerDiv.innerHTML = chipsHtml;
    wrap.appendChild(headerDiv);
  }

  const bodyDiv = document.createElement('div');
  bodyDiv.style.whiteSpace = 'pre-wrap';
  if (isUser) {
    bodyDiv.textContent = String(texto || '');
  } else {
    bodyDiv.innerHTML = formatearTextoChatIASeguro(texto);
  }
  wrap.appendChild(bodyDiv);

  box.appendChild(wrap);
  box.scrollTop = box.scrollHeight;
}

async function ejecutarAccionClienteIA(act) {
  if (!act || act.type !== 'GENERATE_UPLOAD_LOGO') return;
  try {
    const publicLogoUrl = await generarYSubirLogoPng({
      negocio_id: act.negocio_id,
      nombre: act.nombre,
      tipo_negocio: act.tipo_negocio,
      estilo: act.estilo || 'minimalista',
      iniciales: act.iniciales || '',
      color_primario: act.color_primario,
      color_secundario: act.color_secundario
    });

    await supabaseClient.rpc('superadmin_guardar_negocio_completo', {
      p_negocio_id: act.negocio_id,
      p_payload: {
        datos: {
          logo_url: publicLogoUrl,
          color_primario: act.color_primario || null,
          color_secundario: act.color_secundario || null
        }
      }
    });
    toast(`Logo de "${act.nombre}" generado y publicado automáticamente ✅`, 'success');
  } catch (err) {
    toast('El asistente propuso el logo pero falló la subida automática: ' + (err?.message || ''), 'warning');
  }
}

async function enviarMensajeAsistenteIA(mensajeRaw) {
  const texto = String(mensajeRaw || '').trim();
  if (!texto || iaConsultaEnCurso || !supabaseClient) return;

  iaConsultaEnCurso = true;
  if ($('#iaSecretNotice')) $('#iaSecretNotice').classList.add('d-none');
  agregarBurbujaChatIA('user', texto);
  if ($('#iaChatInput')) $('#iaChatInput').value = '';

  const btn = $('#btnEnviarIA');
  const sp = $('#spinnerIA');
  const ic = $('#iconEnviarIA');
  if (btn) btn.disabled = true;
  if (sp) sp.classList.remove('d-none');
  if (ic) ic.classList.add('d-none');

  try {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (!session?.access_token) throw new Error('Sesión expirada. Vuelve a iniciar sesión.');

    const baseUrl = String(window.SUPABASE_URL || '').replace(/\/+$/, '');
    const resp = await fetchConTimeout(`${baseUrl}/functions/v1/asistente-superadmin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
        'apikey': window.SUPABASE_ANON_KEY
      },
      body: JSON.stringify({
        mensaje: texto,
        historial: iaHistorialChat.slice(-10)
      })
    }, 60000);

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (json?.needs_secret && $('#iaSecretNotice')) {
        $('#iaSecretNotice').classList.remove('d-none');
      }
      throw new Error(json?.error || `Error ${resp.status}`);
    }

    const reply = String(json.reply || 'Operación completada.');
    iaHistorialChat.push({ role: 'user', text: texto });
    iaHistorialChat.push({ role: 'model', text: reply });

    if (Array.isArray(json.client_actions)) {
      for (const act of json.client_actions) {
        await ejecutarAccionClienteIA(act);
      }
    }

    agregarBurbujaChatIA('model', reply, json.acciones_ejecutadas || []);

    if (json.refrescar_tabla) {
      await cargarNegocios();
    }
  } catch (err) {
    agregarBurbujaChatIA('model', `⚠️ ${err?.message || 'Error conectando con el asistente IA.'}`);
  } finally {
    iaConsultaEnCurso = false;
    if (btn) btn.disabled = false;
    if (sp) sp.classList.add('d-none');
    if (ic) ic.classList.remove('d-none');
  }
}

if ($('#btnAbrirAsistenteIA')) {
  $('#btnAbrirAsistenteIA').addEventListener('click', () => {
    const m = $('#modalAsistenteIA');
    if (m && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(m).show();
    }
  });
}
if ($('#iaChatForm')) {
  $('#iaChatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    enviarMensajeAsistenteIA($('#iaChatInput')?.value || '');
  });
}
$$('#iaQuickChips [data-ia-prompt]').forEach(chip => {
  chip.addEventListener('click', () => {
    enviarMensajeAsistenteIA(chip.getAttribute('data-ia-prompt') || '');
  });
});
if ($('#btnLimpiarChatIA')) {
  $('#btnLimpiarChatIA').addEventListener('click', () => {
    iaHistorialChat = [];
    if ($('#iaChatMessages')) {
      $('#iaChatMessages').innerHTML = '<div class="bg-white border rounded-3 p-3 shadow-sm small"><div class="fw-bold text-success mb-1"><i class="bi bi-robot me-1"></i>Conversación reiniciada</div>Indícame qué tienda quieres crear, diseñar o configurar.</div>';
    }
  });
}

// Inicialización al cargar
checkSession();
