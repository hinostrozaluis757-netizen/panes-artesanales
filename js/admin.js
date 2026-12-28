// ARCHIVO: js/admin.js
let supabaseClient = null;
try {
  if (window.supabase && window.SUPABASE_URL && window.SUPABASE_ANON_KEY) {
    supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
  } else { alert("Faltan las llaves de conexión en config.js"); }
} catch (e) { alert("Error al iniciar Supabase: " + e.message); }

// Variables de estado global
window.negocioAdminActual = null;
let realtimeChannel = null;
let authResolutionSeq = 0;
let isSigningOut = false;
let cuentaSuspendidaAdmin = false;

const PLAN_CAPABILITIES_ADMIN = {
  basico: {
    label: 'Plan Básico',
    maxProductos: 30,
    posFisico: false,
    lotesFefo: false,
    coloresCustom: false,
    badgeClass: 'bg-secondary-subtle text-dark border'
  },
  pro: {
    label: 'Plan Pro',
    maxProductos: 300,
    posFisico: true,
    lotesFefo: true,
    coloresCustom: true,
    badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle'
  },
  enterprise: {
    label: 'Plan Enterprise',
    maxProductos: Infinity,
    posFisico: true,
    lotesFefo: true,
    coloresCustom: true,
    badgeClass: 'bg-warning-subtle text-dark border border-warning-subtle'
  }
};

function normalizarPlanAdmin(planRaw) {
  const clean = String(planRaw || '').trim().toLowerCase();
  return PLAN_CAPABILITIES_ADMIN[clean] ? clean : 'basico';
}

function obtenerCapacidadesPlanActivo() {
  const plan = normalizarPlanAdmin(window.negocioAdminActual?.plan);
  return { plan, ...PLAN_CAPABILITIES_ADMIN[plan] };
}

const SIGNED_URL_CACHE_TTL_MS = 45 * 60 * 1000;
const SIGNED_URL_CACHE_MAX_ENTRIES = 1000;
const signedUrlCache = new Map();
let ordersRenderSeq = 0;
let cajaRenderSeq = 0;
let searchOrdersDebounceTimer = null;

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .catch(() => {});
}

const GIRO_CATEGORIAS_ADMIN_FALLBACK = {
  general: {
    tituloProductos: 'Gestión de Productos',
    categorias: [
      { value: 'Destacados', label: '⭐ Destacados' },
      { value: 'Novedades', label: '🆕 Novedades' },
      { value: 'Ofertas', label: '🔥 Ofertas' },
      { value: 'Varios', label: '🛍️ Varios' }
    ]
  }
};

const GIRO_CATEGORIAS_ADMIN = (window.GIROS_CONFIG && window.GIROS_CONFIG.giros)
  ? Object.fromEntries(
      Object.keys(window.GIROS_CONFIG.giros).map(clave => [
        clave,
        window.GIROS_CONFIG.obtenerCategoriasAdmin(clave)
      ])
    )
  : GIRO_CATEGORIAS_ADMIN_FALLBACK;

let allOrders = [], currentPeriod = 'hoy', chartInstance = null;
let allProducts = [], editingProduct = null;
let currentAdminCategory = 'Todos';
let currentCajaPeriod = 'hoy'; // Variable para el filtro de caja
let currentGastosPeriod = 'hoy';
let currentGastosTipoFiltro = 'todos';
let allMovimientosCaja = [];

// Variables de estado del módulo POS y Escáner QR
let html5QrCode = null;
let escanerActivo = false;
let escanerTransicionando = false;
let camaraPausadaPorModal = false;
let posLookupEnCurso = false;
let modalProductoDesdePOS = false;
let pendingPosModalFocusId = null;
let posCart = [];
let posAudioCtx = null;
const posScanCooldowns = new Map();
const POS_SCAN_COOLDOWN_MS = 1800;

// Variables de estado independientes del módulo Venta Rápida (Express)
let carritoExpress = [];
let productosExpressCache = [];
let procesandoVentaExpress = false;

// Variables de estado del módulo Métodos de Pago
let pagosSqlFaltanteAdmin = false;
let guardandoPagosAdmin = false;

// Variables de estado de procesamiento de imágenes (productos y portada)
const IMAGEN_TARGET_MAX_BYTES = 148 * 1000; // < 150 KB
const IMAGEN_MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB máximo de entrada
const PRODUCTO_MAX_WIDTH_PX = 1000;
const PRODUCTO_MAX_HEIGHT_PX = 1000;
let productoImagenProcesadaPendiente = null; // { blob, file, ext, mime, width, height, bytes, originalBytes, previewUrl }
let procesandoImagenProducto = false;
let productoImagenPromise = null;
let productoImagenSeq = 0;

// Variables de estado del módulo Diseño de mi tienda (PASO 5)
let guardandoDisenoAdmin = false;
let procesandoImagenDiseno = false;
let portadaProcesadaPendiente = null; // { blob, file, ext, mime, width, height, bytes, originalBytes, previewUrl }
let portadaMarcadaParaQuitar = false;
let categoriasSesionAdmin = new Set();

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const fmt = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
const fmtDate = (iso) => new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => /^https:\/\//i.test(u || '') ? esc(u) : '';
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const getNegocioActivoId = () => (window.negocioAdminActual && window.negocioAdminActual.id)
  ? String(window.negocioAdminActual.id)
  : null;

function getTenantIdOrThrow() {
  const id = getNegocioActivoId();
  if (!id) {
    throw new Error('Acceso denegado: no existe un negocio activo autenticado.');
  }
  return id;
}

function obtenerConfigGiroAdmin(tipoNegocio) {
  const clave = String(tipoNegocio || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(GIRO_CATEGORIAS_ADMIN, clave)
    ? GIRO_CATEGORIAS_ADMIN[clave]
    : GIRO_CATEGORIAS_ADMIN.general;
}

function sincronizarCategoriasAdmin(extraCategoria = null) {
  const tipo = window.negocioAdminActual ? window.negocioAdminActual.tipo_negocio : 'general';
  const cfg = obtenerConfigGiroAdmin(tipo);

  const titleEl = $('#productosSectionTitle');
  if (titleEl) {
    titleEl.textContent = cfg.tituloProductos || 'Gestión de Productos';
  }

  // 5.1: categoriasDefault del kit NO se siembra como categorías existentes;
  // en los filtros de la tabla solo aparecen las categorías reales de los productos del negocio.
  const mapaReales = new Map();
  const mapaLabelsGiro = new Map();
  Object.entries(cfg.etiquetas || {}).forEach(([k, v]) => {
    const cleanKey = String(k || '').trim();
    if (cleanKey) mapaLabelsGiro.set(cleanKey.toLowerCase(), { value: cleanKey, label: v || cleanKey });
  });
  (cfg.categorias || []).forEach(c => {
    const val = String(c.value || '').trim();
    if (val) mapaLabelsGiro.set(val.toLowerCase(), { value: val, label: c.label || val });
  });

  (allProducts || []).forEach(p => {
    const val = String(p.categoria || '').trim();
    if (!val) return;
    const key = val.toLowerCase();
    if (!mapaReales.has(key)) {
      const giroMatch = mapaLabelsGiro.get(key);
      mapaReales.set(key, { value: val, label: giroMatch ? giroMatch.label : val });
    }
  });

  categoriasSesionAdmin.forEach(catSesion => {
    const val = String(catSesion || '').trim();
    if (!val) return;
    const key = val.toLowerCase();
    if (!mapaReales.has(key)) {
      const giroMatch = mapaLabelsGiro.get(key);
      mapaReales.set(key, { value: val, label: giroMatch ? giroMatch.label : val });
    }
  });

  if (extraCategoria) {
    const val = String(extraCategoria).trim();
    if (val) {
      categoriasSesionAdmin.add(val);
      const key = val.toLowerCase();
      if (!mapaReales.has(key)) {
        const giroMatch = mapaLabelsGiro.get(key);
        mapaReales.set(key, { value: val, label: giroMatch ? giroMatch.label : val });
      }
    }
  }

  const listaReales = [...mapaReales.values()];

  const filterEl = $('#adminCategoryFilter');
  if (filterEl) {
    const existeActual = currentAdminCategory === 'Todos' || listaReales.some(c => c.value === currentAdminCategory);
    if (!existeActual) currentAdminCategory = 'Todos';

    filterEl.innerHTML = [
      `<button type="button" class="btn btn-outline-secondary ${currentAdminCategory === 'Todos' ? 'active' : ''}" data-filter="Todos">Todos</button>`,
      ...listaReales.map(c =>
        `<button type="button" class="btn btn-outline-secondary ${currentAdminCategory === c.value ? 'active' : ''}" data-filter="${esc(c.value)}">${esc(c.label)}</button>`
      )
    ].join('');
  }

  // En el selector del formulario (#pCat): mostrar las categorías existentes del negocio
  // (o un placeholder si aún no tiene ninguna creada para que elija de las sugerencias o escriba una).
  const selectEl = $('#pCat');
  if (selectEl) {
    const prevValue = extraCategoria ? String(extraCategoria).trim() : selectEl.value;
    if (listaReales.length > 0) {
      selectEl.innerHTML = listaReales
        .map(c => `<option value="${esc(c.value)}">${esc(c.value)}</option>`)
        .join('');
      if (prevValue && listaReales.some(c => c.value.toLowerCase() === prevValue.toLowerCase())) {
        const match = listaReales.find(c => c.value.toLowerCase() === prevValue.toLowerCase());
        selectEl.value = match.value;
      } else {
        selectEl.value = listaReales[0].value;
      }
    } else {
      selectEl.innerHTML = '<option value="">Selecciona una sugerencia o escribe una categoría...</option>';
      selectEl.value = '';
    }
  }

  // 5.1: Mostrar categoriasDefault del kit como sugerencias interactivas cuando el dueño crea una categoría
  const sugContainer = $('#pCatSugerenciasGiro');
  if (sugContainer) {
    const catActivaForm = selectEl ? String(selectEl.value || '').trim().toLowerCase() : '';
    sugContainer.innerHTML = (cfg.categorias || []).map(c => {
      const val = String(c.value || '').trim();
      const activa = val.toLowerCase() === catActivaForm;
      const btnCls = activa
        ? 'btn btn-sm btn-success rounded-pill py-0 px-2 small btn-sug-cat-giro'
        : 'btn btn-sm btn-outline-secondary rounded-pill py-0 px-2 small btn-sug-cat-giro';
      return `<button type="button" class="${btnCls}" data-cat="${esc(val)}">+ ${esc(val)}</button>`;
    }).join('');

    $$('#pCatSugerenciasGiro .btn-sug-cat-giro').forEach(btn => {
      btn.addEventListener('click', () => {
        const catElegida = String(btn.dataset.cat || '').trim();
        if (!catElegida) return;
        sincronizarCategoriasAdmin(catElegida);
      });
    });
  }
}

function resetearEstadoAdmin() {
  if (realtimeChannel && supabaseClient) {
    try { supabaseClient.removeChannel(realtimeChannel); } catch (_) {}
  }
  realtimeChannel = null;
  window.negocioAdminActual = null;
  cuentaSuspendidaAdmin = false;

  const bannerSusp = $('#bannerSuspensionAdmin');
  if (bannerSusp) bannerSusp.remove();

  $$('[data-suspended-locked="1"]').forEach(el => {
    el.disabled = false;
    el.classList.remove('disabled');
    el.removeAttribute('aria-disabled');
    delete el.dataset.suspendedLocked;
  });

  allOrders = [];
  allProducts = [];
  allMovimientosCaja = [];
  editingProduct = null;
  ordersRenderSeq++;
  cajaRenderSeq++;
  signedUrlCache.clear();
  if (searchOrdersDebounceTimer) {
    clearTimeout(searchOrdersDebounceTimer);
    searchOrdersDebounceTimer = null;
  }
  currentAdminCategory = 'Todos';
  currentPeriod = 'hoy';
  currentCajaPeriod = 'hoy';
  currentGastosPeriod = 'hoy';
  currentGastosTipoFiltro = 'todos';
  posCart = [];
  posScanCooldowns.clear();
  posLookupEnCurso = false;
  modalProductoDesdePOS = false;
  pendingPosModalFocusId = null;

  carritoExpress = [];
  productosExpressCache = [];
  procesandoVentaExpress = false;

  categoriasSesionAdmin.clear();
  productoImagenSeq++;
  procesandoImagenProducto = false;
  productoImagenPromise = null;
  if (typeof limpiarProductoImagenProcesadaPendiente === 'function') {
    limpiarProductoImagenProcesadaPendiente();
  }

  if (chartInstance) {
    try { chartInstance.destroy(); } catch (_) {}
    chartInstance = null;
  }

  if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    ['#productModal', '#acceptOrderModal', '#posGlobalLookupModal', '#modalLotesProducto', '#modalMovimientoCaja'].forEach(sel => {
      const el = $(sel);
      if (!el) return;
      const inst = bootstrap.Modal.getInstance(el);
      if (inst) {
        try { inst.hide(); } catch (_) {}
      }
    });
  }

  document.title = 'Admin - Panel de Administración';
  const brandEl = $('#adminBrandTitle');
  if (brandEl) brandEl.innerHTML = '<i class="bi bi-shop"></i> Admin';
  const emailEl = $('#userEmail');
  if (emailEl) emailEl.textContent = '';

  const btnTienda = $('#btnVerTienda');
  if (btnTienda) {
    btnTienda.href = '#';
    btnTienda.classList.add('disabled');
    btnTienda.setAttribute('aria-disabled', 'true');
  }
  const planBadge = $('#planBadgeNavbar');
  if (planBadge) {
    planBadge.className = 'badge bg-secondary-subtle text-dark border rounded-pill px-3 py-2 d-none d-sm-inline-block';
    planBadge.textContent = 'Plan Básico';
  }
  const prodPlanEl = $('#productosPlanUso');
  if (prodPlanEl) {
    prodPlanEl.className = 'badge bg-light text-dark border rounded-pill px-3 py-2';
    prodPlanEl.textContent = '0 / 30 productos';
  }
  $$('#adminTabs .nav-link[data-target="tabPOS"], #adminTabs .nav-link[data-target="tabVentaExpress"]').forEach(btn => {
    const li = btn.closest('li');
    if (li) li.classList.remove('d-none');
  });
  if ($('#panelAlertasVencimiento')) $('#panelAlertasVencimiento').classList.remove('d-none');

  const setText = (sel, val) => { const el = $(sel); if (el) el.textContent = val; };
  setText('#kpiIngresos', 'S/ 0.00');
  setText('#kpiPedidos', '0');
  setText('#kpiClientes', '0');
  setText('#kpiTicket', 'S/ 0.00');
  setText('#cajaTotalDigital', 'S/ 0.00');
  setText('#cajaEfectivo', 'S/ 0.00');
  setText('#cajaEfectivoCount', '0 pedidos');
  setText('#cajaYape', 'S/ 0.00');
  setText('#cajaYapeCount', '0 pedidos');
  setText('#cajaBanco', 'S/ 0.00');
  setText('#cajaBancoCount', '0 pedidos');

  if ($('#topProducts')) $('#topProducts').innerHTML = '<p class="text-muted text-center small mb-0">Sin ventas</p>';
  if ($('#ordersTable')) $('#ordersTable').innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Sin pedidos</td></tr>';
  if ($('#productsTable')) $('#productsTable').innerHTML = '<tr><td colspan="7" class="text-center text-muted py-4">Sin productos</td></tr>';
  if ($('#cajaTableBody')) $('#cajaTableBody').innerHTML = '<tr><td colspan="6" class="text-center text-muted py-4">No hay movimientos en este período.</td></tr>';
  if ($('#posProductSuggestions')) $('#posProductSuggestions').innerHTML = '';
  if ($('#lotesProductoNombre')) $('#lotesProductoNombre').textContent = '';
  if ($('#lotesStockTotal')) $('#lotesStockTotal').textContent = 'Stock: 0 u.';
  if ($('#tablaLotesBody')) $('#tablaLotesBody').innerHTML = '';
  if ($('#searchOrders')) $('#searchOrders').value = '';

  const alertasBadge = $('#alertasVencimientoBadge');
  if (alertasBadge) {
    alertasBadge.className = 'badge bg-secondary rounded-pill px-3 py-2';
    alertasBadge.textContent = '0 alertas';
  }
  if ($('#alertasVencimientoList')) {
    $('#alertasVencimientoList').innerHTML = '<p class="text-muted small mb-0">Sin datos cargados.</p>';
  }

  $$('#periodFilter button').forEach(b => b.classList.toggle('active', b.dataset.period === 'hoy'));
  $$('#cajaPeriodFilter button').forEach(b => b.classList.toggle('active', b.dataset.period === 'hoy'));
  $$('#gastosPeriodFilter button').forEach(b => b.classList.toggle('active', b.dataset.period === 'hoy'));
  $$('#gastosTipoFiltro button').forEach(b => b.classList.toggle('active', b.dataset.tipo === 'todos'));

  if ($('#productosSectionTitle')) $('#productosSectionTitle').textContent = 'Gestión de Productos';
  if ($('#adminCategoryFilter')) {
    $('#adminCategoryFilter').innerHTML = '<button type="button" class="btn btn-outline-secondary active" data-filter="Todos">Todos</button>';
  }
  if ($('#pCat')) $('#pCat').innerHTML = '';

  if ($('#pId')) $('#pId').value = '';
  if ($('#buscadorExpress')) $('#buscadorExpress').value = '';
  if ($('#gridProductosExpress')) $('#gridProductosExpress').innerHTML = '';

  $$('#adminTabs .nav-link').forEach(b => b.classList.toggle('active', b.dataset.target === 'tabPedidos'));
  if ($('#tabPedidos')) $('#tabPedidos').classList.remove('d-none');
  ['#tabProductos', '#tabGastos', '#tabCaja', '#tabPOS', '#tabVentaExpress'].forEach(sel => {
    const el = $(sel);
    if (el) el.classList.add('d-none');
  });
  renderPosCart();
  renderCarritoExpress();
}

function normalizarPathComprobante(valor, negocioId = null) {
  if (!valor) return null;
  try {
    let path = String(valor).trim();
    if (/^https?:\/\//i.test(path)) {
      const marker = '/comprobantes/';
      const idx = path.indexOf(marker);
      if (idx === -1) return null;
      path = decodeURIComponent(path.slice(idx + marker.length).split('?')[0]);
    }
    path = path.replace(/^\/+/, '');
    if (!path || path.includes('..')) return null;
    if (negocioId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i.test(path)) {
      const folder = path.split('/')[0].toLowerCase();
      if (folder !== String(negocioId).trim().toLowerCase()) return null;
    }
    return path;
  } catch (_) {
    return null;
  }
}

async function obtenerUrlsFirmadasLote(valores = [], negocioId = null) {
  const resultado = new Array(valores.length).fill(null);
  if (!valores.length || !supabaseClient) return resultado;

  const ahora = Date.now();
  const pathsPorIndice = valores.map(v => normalizarPathComprobante(v, negocioId));
  const faltantes = [];
  const vistos = new Set();

  pathsPorIndice.forEach((path) => {
    if (!path || vistos.has(path)) return;
    vistos.add(path);
    const cached = signedUrlCache.get(path);
    if (cached && cached.expiresAt > ahora && /^https:\/\//i.test(cached.url)) {
      return;
    }
    signedUrlCache.delete(path);
    faltantes.push(path);
  });

  if (faltantes.length > 0) {
    const storageBucket = supabaseClient.storage.from('comprobantes');
    const BATCH_SIZE = 100;
    for (let i = 0; i < faltantes.length; i += BATCH_SIZE) {
      const lote = faltantes.slice(i, i + BATCH_SIZE);
      try {
        if (typeof storageBucket.createSignedUrls === 'function') {
          const { data, error } = await storageBucket.createSignedUrls(lote, 3600);
          if (error) {
            console.error('Error generando URLs firmadas en lote:', error);
            continue;
          }
          (data || []).forEach((item, idx) => {
            const p = item?.path || lote[idx];
            const url = item && !item.error && item.signedUrl && /^https:\/\//i.test(item.signedUrl)
              ? item.signedUrl
              : null;
            if (p && url) {
              if (signedUrlCache.size >= SIGNED_URL_CACHE_MAX_ENTRIES) {
                const oldestKey = signedUrlCache.keys().next().value;
                if (oldestKey) signedUrlCache.delete(oldestKey);
              }
              signedUrlCache.set(p, { url, expiresAt: Date.now() + SIGNED_URL_CACHE_TTL_MS });
            }
          });
        } else {
          const res = await Promise.all(lote.map(p => storageBucket.createSignedUrl(p, 3600)));
          res.forEach((r, idx) => {
            const p = lote[idx];
            const url = r?.data?.signedUrl && /^https:\/\//i.test(r.data.signedUrl) ? r.data.signedUrl : null;
            if (p && url) {
              signedUrlCache.set(p, { url, expiresAt: Date.now() + SIGNED_URL_CACHE_TTL_MS });
            }
          });
        }
      } catch (err) {
        console.error('Excepción en obtenerUrlsFirmadasLote:', err);
      }
    }
  }

  return pathsPorIndice.map(p => {
    if (!p) return null;
    const hit = signedUrlCache.get(p);
    return (hit && hit.expiresAt > Date.now()) ? safeUrl(hit.url) : null;
  });
}

async function obtenerUrlFirmada(valor) {
  const [url] = await obtenerUrlsFirmadasLote([valor], getNegocioActivoId());
  return url;
}

let adminToastSeq = 0;
function toast(msg, type = 'success') {
  const container = $('#toastContainer');
  if (!container) return;
  const id = 't-' + Date.now() + '-' + (++adminToastSeq);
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
    const t = new bootstrap.Toast(toastEl, { delay: 3000 });
    t.show();
    toastEl.addEventListener('hidden.bs.toast', () => toastEl.remove(), { once: true });
  }
}

// =============================================================================
// LOGIN Y RESOLUCIÓN ZERO-TRUST DE NEGOCIO (MULTI-TENANT)
// =============================================================================
async function checkSession() {
  if (!supabaseClient) {
    resetearEstadoAdmin();
    showLogin();
    return;
  }
  const { data: { user }, error } = await supabaseClient.auth.getUser();
  if (error || !user || !user.id) {
    resetearEstadoAdmin();
    showLogin();
    return;
  }
  await resolverNegocioYIniciar();
}

function showLogin() { 
  $('#loginView').classList.remove('d-none'); 
  $('#dashboardView').classList.add('d-none'); 
}

function mostrarErrorLogin(mensaje) {
  const errEl = $('#loginError');
  if (!errEl) return;
  errEl.textContent = mensaje;
  errEl.classList.remove('d-none');
}

function limpiarErrorLogin() {
  const errEl = $('#loginError');
  if (!errEl) return;
  errEl.textContent = '';
  errEl.classList.add('d-none');
}

async function resolverNegocioYIniciar() {
  const seq = ++authResolutionSeq;
  try {
    try { await detenerEscanerPOS(); } catch (_) {}
    resetearEstadoAdmin();

    if (!supabaseClient) {
      showLogin();
      return;
    }

    // Zero-Trust: obtener usuario autenticado directo del servidor Auth (sin depender de caché)
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (seq !== authResolutionSeq) return;

    if (userError || !user || !user.id) {
      try {
        isSigningOut = true;
        await supabaseClient.auth.signOut();
      } catch (_) {}
      finally {
        isSigningOut = false;
      }
      resetearEstadoAdmin();
      showLogin();
      return;
    }

    // Consulta estricta filtrando exclusivamente por el owner_id del JWT real
    const { data: negocios, error } = await supabaseClient
      .from('negocios')
      .select('*')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: true });

    if (seq !== authResolutionSeq) return;

    if (error) {
      console.error('Error al consultar negocios asignados:', error);
      try {
        isSigningOut = true;
        await supabaseClient.auth.signOut();
      } catch (_) {}
      finally {
        isSigningOut = false;
      }
      resetearEstadoAdmin();
      showLogin();
      mostrarErrorLogin('Error de conexión al consultar tu negocio: ' + (error.message || 'intenta nuevamente.'));
      return;
    }

    // Validación Zero-Trust en cliente: solo aceptar registros cuyo owner_id coincida exactamente con user.id
    const negociosPropios = (negocios || []).filter(
      n => n && n.id && String(n.owner_id || '') === String(user.id)
    );

    if (negociosPropios.length === 0) {
      try {
        isSigningOut = true;
        await supabaseClient.auth.signOut();
      } catch (_) {}
      finally {
        isSigningOut = false;
      }
      resetearEstadoAdmin();
      showLogin();
      mostrarErrorLogin('Usuario autenticado, pero no tiene un negocio asignado. Contacta al administrador de la plataforma');
      return;
    }

    const storedNegId = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('adminActiveNegocioId') : null;
    const negocioElegido = (storedNegId && negociosPropios.find(n => String(n.id) === String(storedNegId)))
      || negociosPropios.find(n => n.activo !== false)
      || negociosPropios[0];

    const selectorNeg = $('#adminNegocioSelector');
    if (selectorNeg) {
      if (negociosPropios.length > 1) {
        selectorNeg.innerHTML = negociosPropios.map(n =>
          `<option value="${esc(n.id)}" ${String(n.id) === String(negocioElegido.id) ? 'selected' : ''}>${esc(n.nombre)}${n.activo === false ? ' (Suspendido)' : ''}</option>`
        ).join('');
        selectorNeg.classList.remove('d-none');
        selectorNeg.onchange = () => {
          if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('adminActiveNegocioId', selectorNeg.value);
          resolverNegocioYIniciar();
        };
      } else {
        selectorNeg.innerHTML = '';
        selectorNeg.classList.add('d-none');
      }
    }

    // Consultar plan comercial vigente en negocios_gobierno (sin romper si la tabla no existe aún)
    let planNegocio = negocioElegido.plan || 'basico';
    try {
      const { data: gobPlan } = await supabaseClient
        .from('negocios_gobierno')
        .select('plan')
        .eq('negocio_id', negocioElegido.id)
        .maybeSingle();
      if (seq !== authResolutionSeq) return;
      if (gobPlan && gobPlan.plan) {
        planNegocio = gobPlan.plan;
      }
    } catch (_) {}
    negocioElegido.plan = normalizarPlanAdmin(planNegocio);

    if (negocioElegido.activo === false) {
      window.negocioAdminActual = negocioElegido;
      await aplicarBloqueoSuspension(negocioElegido, user.email || '');
      return;
    }

    window.negocioAdminActual = negocioElegido;

    // Mostrar el dashboard una vez resuelto y validado el negocio
    showDashboard(user.email || '');
  } catch (err) {
    console.error('Excepción al resolver negocio:', err);
    try { if (supabaseClient) await supabaseClient.auth.signOut(); } catch (_) {}
    resetearEstadoAdmin();
    showLogin();
    mostrarErrorLogin('Ocurrió un error inesperado al resolver tu negocio.');
  }
}

async function aplicarBloqueoSuspension(negocio, email = '') {
  cuentaSuspendidaAdmin = true;

  try { await detenerEscanerPOS(); } catch (_) {}
  if (realtimeChannel && supabaseClient) {
    try { supabaseClient.removeChannel(realtimeChannel); } catch (_) {}
    realtimeChannel = null;
  }

  if ($('#loginView')) $('#loginView').classList.add('d-none');
  if ($('#dashboardView')) $('#dashboardView').classList.remove('d-none');
  if ($('#userEmail')) $('#userEmail').textContent = email;

  actualizarIdentidadPanel();

  let motivo = '';
  if (supabaseClient && negocio && negocio.id) {
    try {
      const { data: gob } = await supabaseClient
        .from('negocios_gobierno')
        .select('motivo_suspension')
        .eq('negocio_id', negocio.id)
        .maybeSingle();
      if (gob && gob.motivo_suspension) {
        motivo = String(gob.motivo_suspension).trim();
      }
    } catch (_) {
      // Ignorar si negocios_gobierno aún no existe o falla
    }
  }

  const mainContainer = $('#dashboardView .container-fluid.py-4');
  if (mainContainer) {
    const prev = $('#bannerSuspensionAdmin');
    if (prev) prev.remove();
    const banner = document.createElement('div');
    banner.id = 'bannerSuspensionAdmin';
    banner.className = 'alert alert-danger border-0 shadow-sm d-flex align-items-start gap-3 mb-4';
    banner.setAttribute('role', 'alert');
    banner.innerHTML = `
      <i class="bi bi-shield-lock-fill fs-3 text-danger"></i>
      <div>
        <h5 class="fw-bold mb-1">Tu cuenta está suspendida. Contacta al administrador de la plataforma.</h5>
        ${motivo ? `<p class="mb-0 small"><strong>Motivo:</strong> ${esc(motivo)}</p>` : ''}
      </div>
    `;
    mainContainer.prepend(banner);
  }

  $$('#adminTabs .nav-link').forEach(btn => {
    btn.disabled = true;
    btn.classList.add('disabled');
    btn.setAttribute('aria-disabled', 'true');
    btn.dataset.suspendedLocked = '1';
  });

  const btnTienda = $('#btnVerTienda');
  if (btnTienda) {
    btnTienda.href = '#';
    btnTienda.classList.add('disabled');
    btnTienda.setAttribute('aria-disabled', 'true');
  }

  $$('#dashboardView .container-fluid button, #dashboardView .container-fluid input, #dashboardView .container-fluid select').forEach(el => {
    if (el.id === 'logoutBtn' || el.id === 'adminNegocioSelector') return;
    if (!el.disabled) {
      el.disabled = true;
      el.dataset.suspendedLocked = '1';
    }
  });
}

function aplicarCapacidadesPlanUI() {
  const caps = obtenerCapacidadesPlanActivo();

  const planBadge = $('#planBadgeNavbar');
  if (planBadge) {
    planBadge.className = `badge ${caps.badgeClass} rounded-pill px-3 py-2 d-none d-sm-inline-block`;
    planBadge.textContent = caps.label;
  }

  const totalProd = Array.isArray(allProducts) ? allProducts.length : 0;
  const prodPlanEl = $('#productosPlanUso');
  if (prodPlanEl) {
    if (Number.isFinite(caps.maxProductos)) {
      const limiteAlcanzado = totalProd >= caps.maxProductos;
      prodPlanEl.className = limiteAlcanzado
        ? 'badge bg-danger-subtle text-danger border border-danger-subtle rounded-pill px-3 py-2'
        : 'badge bg-light text-dark border rounded-pill px-3 py-2';
      prodPlanEl.textContent = `${totalProd} / ${caps.maxProductos} productos (${caps.label})`;
    } else {
      prodPlanEl.className = 'badge bg-success-subtle text-success border border-success-subtle rounded-pill px-3 py-2';
      prodPlanEl.textContent = `${totalProd} productos · Ilimitado (${caps.label})`;
    }
  }

  $$('#adminTabs .nav-link[data-target="tabPOS"], #adminTabs .nav-link[data-target="tabVentaExpress"]').forEach(btn => {
    const li = btn.closest('li');
    if (li) li.classList.toggle('d-none', !caps.posFisico);
  });

  if (!caps.posFisico) {
    const posVisible = $('#tabPOS') && !$('#tabPOS').classList.contains('d-none');
    const expressVisible = $('#tabVentaExpress') && !$('#tabVentaExpress').classList.contains('d-none');
    if (posVisible || expressVisible) {
      try { detenerEscanerPOS(); } catch (_) {}
      $('#tabPOS')?.classList.add('d-none');
      $('#tabVentaExpress')?.classList.add('d-none');
      $('#tabPedidos')?.classList.remove('d-none');
      $$('#adminTabs .nav-link').forEach(b => b.classList.toggle('active', b.dataset.target === 'tabPedidos'));
    }
  }

  if ($('#panelAlertasVencimiento')) {
    $('#panelAlertasVencimiento').classList.toggle('d-none', !caps.lotesFefo);
  }
}

function validarCapacidadNuevoProductoAdmin({ mostrarToast = true } = {}) {
  const caps = obtenerCapacidadesPlanActivo();
  if (Number.isFinite(caps.maxProductos) && allProducts.length >= caps.maxProductos) {
    if (mostrarToast) {
      toast(`Has alcanzado el límite de ${caps.maxProductos} productos del ${caps.label}. Actualiza a Pro o Enterprise.`, 'warning');
    }
    return false;
  }
  return true;
}

function showDashboard(email) {
  if (!getNegocioActivoId()) {
    resetearEstadoAdmin();
    showLogin();
    return;
  }

  $('#loginView').classList.add('d-none'); 
  $('#dashboardView').classList.remove('d-none'); 
  $('#userEmail').textContent = email; 

  // Hidratar identidad visual, capacidades del plan y categorías del giro del negocio en el panel
  actualizarIdentidadPanel();
  aplicarCapacidadesPlanUI();

  // Suscribir eventos en tiempo real exclusivamente para este negocio_id
  setupRealtimeOrders();

  // Carga asíncrona aislada de pedidos, productos, movimientos de caja y alertas de vencimiento
  loadOrders(); 
  loadProducts();
  loadMovimientosCaja();
  if (obtenerCapacidadesPlanActivo().lotesFefo) {
    cargarAlertasVencimiento();
  }
}

function actualizarIdentidadPanel() {
  if (!window.negocioAdminActual) return;
  const { nombre, logo_url, slug } = window.negocioAdminActual;
  const nombreSeguro = String(nombre || 'Mi Negocio').trim();

  // Actualizar título de la pestaña
  document.title = `${nombreSeguro} · Admin`;

  // Actualizar brand en la barra de navegación
  const brandEl = $('#adminBrandTitle');
  if (brandEl) {
    const cleanLogo = safeUrl(logo_url);
    if (cleanLogo) {
      brandEl.innerHTML = `<img src="${cleanLogo}" alt="${esc(nombreSeguro)}" style="width:28px; height:28px; border-radius:6px; object-fit:contain;"> ${esc(nombreSeguro)} · Admin`;
    } else {
      brandEl.innerHTML = `<i class="bi bi-shop"></i> ${esc(nombreSeguro)} · Admin`;
    }
  }

  // Actualizar enlace a la tienda pública (sin fallback a ningún otro negocio)
  const btnTienda = $('#btnVerTienda');
  if (btnTienda) {
    const slugLimpio = String(slug || '').trim();
    if (slugLimpio) {
      btnTienda.href = `index.html?tienda=${encodeURIComponent(slugLimpio)}`;
      btnTienda.classList.remove('disabled');
      btnTienda.removeAttribute('aria-disabled');
    } else {
      btnTienda.href = '#';
      btnTienda.classList.add('disabled');
      btnTienda.setAttribute('aria-disabled', 'true');
    }
  }

  // Sincronizar título y categorías del catálogo
  sincronizarCategoriasAdmin();
}

// Suscripción Realtime filtrada estrictamente por negocio_id
function setupRealtimeOrders() {
  if (!supabaseClient || !getNegocioActivoId()) return;
  if (realtimeChannel) {
    try { supabaseClient.removeChannel(realtimeChannel); } catch (_) {}
    realtimeChannel = null;
  }

  const negocioIdCanal = getNegocioActivoId();
  realtimeChannel = supabaseClient
    .channel('pedidos-admin-' + negocioIdCanal)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'pedidos',
      filter: 'negocio_id=eq.' + negocioIdCanal
    }, (payload) => {
      const activeId = getNegocioActivoId();
      if (!activeId || activeId !== negocioIdCanal) return;
      const rowNegId = payload?.new?.negocio_id || payload?.old?.negocio_id;
      if (rowNegId && String(rowNegId) !== activeId) return;

      loadOrders();
      if (payload.eventType === 'INSERT' && payload.new && payload.new.tipo_entrega !== 'Presencial') {
        toast(`🔔 ¡Nuevo pedido recibido! (#${payload.new.numero_pedido || ''})`, 'success');
      }
    })
    .subscribe();
}

if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === 'function') {
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (isSigningOut) return;
    if (event === 'SIGNED_OUT') {
      authResolutionSeq++;
      try { detenerEscanerPOS(); } catch (_) {}
      resetearEstadoAdmin();
      showLogin();
      return;
    }
    if ((event === 'SIGNED_IN' || event === 'USER_UPDATED') && session && session.user) {
      const ownerActual = window.negocioAdminActual ? String(window.negocioAdminActual.owner_id || '') : '';
      if (ownerActual && String(session.user.id) !== ownerActual) {
        resolverNegocioYIniciar();
      }
    }
  });
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  resetearEstadoAdmin();
  const btn = $('#loginBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = 'Verificando...'; limpiarErrorLogin();
  try {
    const { error } = await supabaseClient.auth.signInWithPassword({ 
      email: $('#loginEmail').value.trim(), 
      password: $('#loginPassword').value 
    });
    if (error) {
      mostrarErrorLogin('❌ Credenciales incorrectas');
    } else {
      await resolverNegocioYIniciar();
    }
  } catch (err) {
    console.error('Excepción en inicio de sesión:', err);
    mostrarErrorLogin('Error de conexión al iniciar sesión. Intenta nuevamente.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
});

$('#logoutBtn').addEventListener('click', async () => { 
  isSigningOut = true;
  authResolutionSeq++;
  try {
    try { await detenerEscanerPOS(); } catch (_) {}
    if (supabaseClient) {
      try { await supabaseClient.auth.signOut(); } catch (_) {}
    }
  } finally {
    resetearEstadoAdmin();
    limpiarErrorLogin();
    showLogin();
    isSigningOut = false;
  }
});

// NAVEGACIÓN PESTAÑAS PRINCIPALES
$$('#adminTabs .nav-link').forEach(btn => {
  btn.addEventListener('click', async () => {
    if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
    const target = btn.dataset.target;
    if (!target) return;
    const caps = obtenerCapacidadesPlanActivo();
    if ((target === 'tabPOS' || target === 'tabVentaExpress') && !caps.posFisico) {
      toast('POS Físico y Venta Rápida requieren Plan Pro o Enterprise.', 'warning');
      return;
    }
    $$('#adminTabs .nav-link').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    // Ocultar todas las pestañas
    $('#tabPedidos').classList.add('d-none');
    $('#tabProductos').classList.add('d-none');
    if ($('#tabGastos')) $('#tabGastos').classList.add('d-none');
    $('#tabCaja').classList.add('d-none');
    if ($('#tabPOS')) $('#tabPOS').classList.add('d-none');
    if ($('#tabVentaExpress')) $('#tabVentaExpress').classList.add('d-none');
    // Mostrar la seleccionada
    const targetEl = $('#' + target);
    if (targetEl) targetEl.classList.remove('d-none');
    if (target === 'tabGastos') {
      renderGastosDia();
    }
    if (target === 'tabCaja') {
      renderCaja();
    }
    if (target === 'tabVentaExpress') {
      await cargarProductosExpress();
    }
    // Iniciar o liberar la cámara según la pestaña activa
    if (target === 'tabPOS') {
      await iniciarEscanerPOS();
    } else {
      await detenerEscanerPOS();
    }
  });
});

// =============================================================================
// PEDIDOS Y DASHBOARD (FILTRADOS POR negocio_id)
// =============================================================================
async function loadOrders() {
  if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('pedidos')
    .select('*, pedido_items(*)')
    .eq('negocio_id', negocioId)
    .order('fecha', { ascending: false })
    .limit(1000);

  if (getNegocioActivoId() !== negocioId) return;

  if (error) {
    console.error(error);
    allOrders = [];
    renderDashboard();
    renderCaja();
    toast('Error cargando pedidos', 'danger');
    return;
  }

  allOrders = (data || []).filter(o => String(o.negocio_id || '') === negocioId);
  renderDashboard();
  renderCaja(); // Actualizar la caja al cargar pedidos
  renderGastosDia();
}

function getPeriodRange(p) {
  const now = new Date(), start = new Date(now); start.setHours(0,0,0,0);
  if (p === 'semana') start.setDate(start.getDate() - ((start.getDay()+6)%7));
  if (p === 'mes') start.setDate(1); if (p === 'ano') start.setMonth(0,1);
  if (p === 'todo') return { start: new Date(0), end: now };
  return { start, end: now };
}

function filterByPeriod(orders, p) {
  const { start, end } = getPeriodRange(p);
  return orders.filter(o => { const d = new Date(o.fecha); return d >= start && d <= end; });
}

function renderDashboard() {
  const period = filterByPeriod(allOrders, currentPeriod);
  const valid = period.filter(o => o.estado !== 'cancelado');
  const ingresos = valid.reduce((s, o) => s + Number(o.total), 0);
  $('#kpiIngresos').textContent = fmt(ingresos);
  $('#kpiPedidos').textContent = valid.length;
  $('#kpiClientes').textContent = new Set(valid.map(o => o.cliente_telefono)).size;
  $('#kpiTicket').textContent = valid.length > 0 ? fmt(ingresos / valid.length) : 'S/ 0.00';
  renderChart(valid); renderTopProducts(valid); renderOrders(period);
}

function renderChart(orders) {
  const byDay = {};
  orders.forEach(o => { const k = dayKey(new Date(o.fecha)); byDay[k] = (byDay[k]||0) + Number(o.total); });
  const labels = [], values = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d);
    labels.push(d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' })); values.push(byDay[k] || 0);
  }
  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart($('#chartDaily'), {
    type: 'line', data: { labels, datasets: [{ label: 'Ingresos', data: values, borderColor: '#1B4D3E', backgroundColor: 'rgba(27,77,62,0.1)', fill: true, tension: 0.4, borderWidth: 2, pointBackgroundColor: '#D9822B' }] },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { callback: v => `S/ ${v}` } } } }
  });
}

function renderTopProducts(orders) {
  const counts = {};
  orders.forEach(o => (o.pedido_items || []).forEach(it => { counts[it.producto_nombre] = (counts[it.producto_nombre]||0) + it.cantidad; }));
  const sorted = Object.entries(counts).sort((a,b) => b[1]-a[1]).slice(0,6);
  if (!sorted.length) return $('#topProducts').innerHTML = '<p class="text-muted text-center small mb-0">Sin ventas</p>';
  $('#topProducts').innerHTML = sorted.map(([name, qty], i) => `<div class="top-product-item"><div class="d-flex align-items-center"><span class="rank">${i+1}</span><span>${esc(name)}</span></div><span class="fw-bold">${esc(qty)} u.</span></div>`).join('');
}

async function renderOrders(orders) {
  const negocioIdRender = getNegocioActivoId();
  const seq = ++ordersRenderSeq;
  const search = $('#searchOrders').value.toLowerCase().trim();
  const filtered = search ? orders.filter(o =>
    (o.cliente_nombre || '').toLowerCase().includes(search) ||
    (o.cliente_telefono || '').toLowerCase().includes(search) ||
    String(o.numero_pedido || '').includes(search.replace(/^#/, '')) ||
    (o.metodo_pago || '').toLowerCase().includes(search)
  ) : orders;
  if (!filtered.length) return $('#ordersTable').innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Sin pedidos</td></tr>';
  const signedUrls = await obtenerUrlsFirmadasLote(filtered.map(o => o.comprobante_url), negocioIdRender);
  if (seq !== ordersRenderSeq || getNegocioActivoId() !== negocioIdRender) return;
  $('#ordersTable').innerHTML = filtered.map((o, idx) => {
    const signedHref = safeUrl(signedUrls[idx]);
    return `
    <tr>
      <td><span class="badge bg-dark">#${esc(o.numero_pedido)}</span></td><td><small>${fmtDate(o.fecha)}</small></td><td><strong>${esc(o.cliente_nombre)}</strong></td>
      <td><small>${esc(o.cliente_telefono)}</small></td><td><small>${esc(o.tipo_entrega)}</small></td><td><small>${esc(o.metodo_pago)}</small></td>
      <td class="text-end fw-bold">${fmt(o.total)}</td>
      <td>
        <select class="form-select form-select-sm badge-estado estado-${esc(o.estado)}" data-id="${esc(o.id)}" data-prev="${esc(o.estado)}" style="width: auto; min-width: 100px;">
          <option value="pendiente" ${o.estado === 'pendiente' ? 'selected' : ''}>Pendiente</option><option value="aceptado" ${o.estado === 'aceptado' ? 'selected' : ''}>Aceptado</option><option value="en_camino" ${o.estado === 'en_camino' ? 'selected' : ''}>En camino</option><option value="pagado" ${o.estado === 'pagado' ? 'selected' : ''}>Pagado</option>
          <option value="entregado" ${o.estado === 'entregado' ? 'selected' : ''}>Entregado</option><option value="cancelado" ${o.estado === 'cancelado' ? 'selected' : ''}>Cancelado</option>
        </select>${o.estado === 'pendiente' ? `<button type="button" class="btn btn-sm btn-outline-success ms-1 py-1 px-2 btn-accept-order" data-id="${esc(o.id)}" data-num="${esc(o.numero_pedido)}">Aceptar</button>` : (o.estado === 'aceptado' && o.tiempo_estimado_min ? `<small class="text-muted ms-1">(${esc(o.tiempo_estimado_min)} min)</small>` : '')}
      </td>
      <td>${signedHref ? `<a href="${signedHref}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-primary"><i class="bi bi-image"></i></a>` : '<span class="text-muted">—</span>'}</td>
    </tr>`;
  }).join('');
  $$('#ordersTable .btn-accept-order').forEach(btn => btn.addEventListener('click', () => openAcceptOrderModal(btn.dataset.id, btn.dataset.num)));
  $$('#ordersTable select').forEach(sel => sel.addEventListener('change', async () => {
    const id = sel.dataset.id, newState = sel.value;
    const negocioId = getNegocioActivoId();
    if (!negocioId) { sel.value = sel.dataset.prev; return toast('No hay negocio activo', 'danger'); }
    if (sel.dataset.prev === 'pendiente' && newState === 'aceptado') { sel.value = 'pendiente'; return openAcceptOrderModal(id); }
    sel.disabled = true;
    const { data: updData, error } = await supabaseClient
      .from('pedidos')
      .update({ estado: newState })
      .eq('id', id)
      .eq('negocio_id', negocioId)
      .select('id');

    sel.disabled = false;
    if (error || !updData || updData.length === 0) {
      if (error) console.error(error);
      sel.value = sel.dataset.prev;
      const msg = (error?.code === 'P0001' && error?.message)
        ? error.message
        : 'Error al actualizar el estado';
      return toast(msg, 'danger');
    }
    const order = allOrders.find(o => String(o.id) === String(id)); if (order) order.estado = newState;
    sel.className = `form-select form-select-sm badge-estado estado-${newState}`;
    sel.dataset.prev = newState;
    toast(`Pedido actualizado a ${newState}`);
    renderDashboard();
    renderCaja();
    if (newState === 'cancelado') {
      await Promise.all([loadProducts(), cargarAlertasVencimiento()])
        .catch(err => console.warn('Error refrescando stock tras cancelación:', err));
    }
  }));
}

function openAcceptOrderModal(id, num) {
  const order = allOrders.find(o => String(o.id) === String(id));
  $('#acceptOrderId').value = id;
  $('#acceptOrderMinutes').value = '30';
  $('#acceptOrderTitle').textContent = `Aceptar Pedido #${num || (order ? order.numero_pedido : '')}`;
  bootstrap.Modal.getOrCreateInstance($('#acceptOrderModal')).show();
}

if ($('#btnConfirmAcceptOrder')) {
  $('#btnConfirmAcceptOrder').addEventListener('click', async () => {
    const id = $('#acceptOrderId').value;
    const minutos = parseInt($('#acceptOrderMinutes').value, 10);
    const negocioId = getNegocioActivoId();
    if (!id || !minutos || !negocioId) return;
    const btn = $('#btnConfirmAcceptOrder'), orig = btn.textContent;
    btn.disabled = true; btn.textContent = 'Aceptando...';
    const ahoraIso = new Date().toISOString();
    const { data, error } = await supabaseClient
      .from('pedidos')
      .update({ estado: 'aceptado', tiempo_estimado_min: minutos, aceptado_en: ahoraIso })
      .eq('id', id)
      .eq('negocio_id', negocioId)
      .eq('estado', 'pendiente')
      .select();

    btn.disabled = false; btn.textContent = orig;
    bootstrap.Modal.getOrCreateInstance($('#acceptOrderModal')).hide();
    if (error) { console.error(error); return toast('Error al aceptar el pedido: ' + (error.message || ''), 'danger'); }
    if (!data || data.length === 0) {
      toast('No se pudo aceptar: el pedido ya no está en estado pendiente.', 'warning');
      return loadOrders();
    }
    const order = allOrders.find(o => String(o.id) === String(id));
    if (order) { order.estado = 'aceptado'; order.tiempo_estimado_min = minutos; order.aceptado_en = ahoraIso; }
    toast(`Pedido aceptado (${minutos} min)`);
    renderDashboard(); renderCaja();
  });
}

$$('#periodFilter button').forEach(btn => btn.addEventListener('click', () => { $$('#periodFilter button').forEach(b => b.classList.remove('active')); btn.classList.add('active'); currentPeriod = btn.dataset.period; renderDashboard(); }));
$('#searchOrders').addEventListener('input', () => {
  if (searchOrdersDebounceTimer) clearTimeout(searchOrdersDebounceTimer);
  const negocioIdDebounce = getNegocioActivoId();
  searchOrdersDebounceTimer = setTimeout(() => {
    if (!negocioIdDebounce || getNegocioActivoId() !== negocioIdDebounce) return;
    renderOrders(filterByPeriod(allOrders, currentPeriod));
  }, 180);
});

$('#btnExportCSV').addEventListener('click', () => {
  const orders = filterByPeriod(allOrders, currentPeriod); if (!orders.length) return toast('Sin datos', 'warning');
  const rows = [['N°','Fecha','Cliente','Teléfono','Entrega','Dirección','Pago','Total','Estado']];
  orders.forEach(o => {
    const fechaLimpia = new Date(o.fecha).toLocaleString('es-PE').replace(',', ''); 
    rows.push([o.numero_pedido, fechaLimpia, o.cliente_nombre, o.cliente_telefono, o.tipo_entrega, o.direccion || '', o.metodo_pago, Number(o.total).toFixed(2), o.estado]);
  });
  const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const slug = (window.negocioAdminActual && window.negocioAdminActual.slug) ? window.negocioAdminActual.slug : 'tienda';
  const a = document.createElement('a'); 
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' })); 
  a.download = `${slug}-${currentPeriod}-${new Date().toISOString().slice(0,10)}.csv`; 
  a.click(); 
  toast('CSV descargado correctamente');
});

// =============================================================================
// GESTIÓN DE PRODUCTOS (CRUD AISLADO POR negocio_id)
// =============================================================================
async function loadProducts() {
  if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('productos')
    .select('*')
    .eq('negocio_id', negocioId)
    .order('nombre');

  if (getNegocioActivoId() !== negocioId) return;

  if (error) {
    console.error(error);
    allProducts = [];
    sincronizarCategoriasAdmin();
    renderAdminProducts();
    actualizarSugerenciasPOS();
    toast('Error cargando productos', 'danger');
    return;
  }

  allProducts = (data || []).filter(p => String(p.negocio_id || '') === negocioId);
  aplicarCapacidadesPlanUI();
  sincronizarCategoriasAdmin();
  renderAdminProducts();
  actualizarSugerenciasPOS();
}

const ADMIN_PROD_PLACEHOLDER_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>';

/**
 * Devuelve el color primario del negocio activo para el placeholder de producto.
 */
function obtenerColorPlaceholderProductoAdmin() {
  const kitGiro = typeof obtenerKitDisenoGiroAdmin === 'function'
    ? obtenerKitDisenoGiroAdmin(window.negocioAdminActual?.tipo_negocio)
    : { primario: '#1B4D3E' };
  const rawHex = String(window.negocioAdminActual?.color_primario || '').trim();
  return /^#[0-9a-f]{6}$/i.test(rawHex) ? rawHex.toUpperCase() : kitGiro.primario;
}

/**
 * Valida que la imagen de un producto use HTTPS antes de renderizarla.
 */
function obtenerUrlImagenProductoAdmin(prod) {
  const raw = String(prod?.imagen_url || '').trim();
  return /^https:\/\//i.test(raw) ? raw : '';
}

/**
 * Hidrata miniaturas de productos en tablas o grillas manteniendo el placeholder en caso de error.
 */
function hidratarMiniaturasProductosAdmin({ selector, idAttr, productos, placeholderSelector, imgClassName = '', imgStyle = '', lazy = false }) {
  const mapaProductos = new Map((productos || []).map(x => [String(x.id), x]));
  $$(selector).forEach(container => {
    const prodId = container.getAttribute(idAttr);
    const prod = mapaProductos.get(String(prodId));
    const rawUrl = obtenerUrlImagenProductoAdmin(prod);
    if (!rawUrl) return;
    const ph = container.querySelector(placeholderSelector);
    const img = document.createElement('img');
    img.alt = String(prod?.nombre || 'Producto');
    if (imgClassName) img.className = imgClassName;
    if (imgStyle) img.style.cssText = imgStyle;
    if (lazy) img.loading = 'lazy';
    img.onload = () => { if (ph) ph.classList.add('d-none'); };
    img.onerror = () => { img.remove(); if (ph) ph.classList.remove('d-none'); };
    if (ph) ph.classList.add('d-none');
    img.src = rawUrl;
    container.appendChild(img);
  });
}

function renderAdminProducts() {
  const caps = obtenerCapacidadesPlanActivo();
  const filtered = currentAdminCategory === 'Todos' ? allProducts : allProducts.filter(p => p.categoria === currentAdminCategory);
  if (!filtered.length) { $('#productsTable').innerHTML = '<tr><td colspan="7" class="text-center text-muted py-4">No hay productos en esta categoría.</td></tr>'; return; }
  const colorKit = obtenerColorPlaceholderProductoAdmin();

  $('#productsTable').innerHTML = filtered.map(p => {
    const stockVal = Number(p.stock ?? 0);
    const stockBadge = stockVal <= 0
      ? '<span class="badge bg-danger"><i class="bi bi-exclamation-triangle me-1"></i>Sin stock (0)</span>'
      : (stockVal <= 5
        ? `<span class="badge bg-warning text-dark">${esc(stockVal)} u.</span>`
        : `<span class="badge bg-success">${esc(stockVal)} u.</span>`);
    const qrHtml = p.codigo_qr
      ? `<code class="small bg-light px-2 py-1 rounded border text-dark">${esc(p.codigo_qr)}</code>`
      : '<span class="text-muted small">—</span>';
    const btnLotesHtml = caps.lotesFefo
      ? `<button type="button" class="btn btn-sm btn-outline-success" data-action="lotes" data-id="${esc(p.id)}" title="Lotes / Ingreso"><i class="bi bi-boxes me-1"></i>Lotes / Ingreso</button>`
      : '';
    const presHtml = p.presentacion ? `<span class="badge bg-light text-dark border ms-1">${esc(p.presentacion)}</span>` : '';
    const hiddenBadge = p.activo === false ? '<span class="badge bg-secondary ms-1">Oculto</span>' : '';
    const priceAntHtml = (Number(p.precio_anterior) > Number(p.precio))
      ? `<small class="text-muted text-decoration-line-through d-block">${fmt(p.precio_anterior)}</small>`
      : '';
    return `
    <tr class="${p.activo === false ? 'opacity-75' : ''}">
      <td data-admin-prod-thumb="${esc(p.id)}">
        <div class="admin-prod-placeholder" style="background-color: ${esc(colorKit)};">${ADMIN_PROD_PLACEHOLDER_SVG}</div>
      </td>
      <td><strong>${esc(p.nombre)}</strong>${presHtml}${hiddenBadge}</td>
      <td>${priceAntHtml}${fmt(p.precio)}</td>
      <td>${stockBadge}</td>
      <td>${qrHtml}</td>
      <td><span class="badge bg-secondary">${esc(p.categoria)}</span></td>
      <td>
        <div class="d-inline-flex gap-1 flex-nowrap">
          ${btnLotesHtml}
          <button type="button" class="btn btn-sm btn-outline-primary" data-action="edit" data-id="${esc(p.id)}" title="Editar"><i class="bi bi-pencil"></i></button>
          <button type="button" class="btn btn-sm btn-outline-danger" data-action="delete" data-id="${esc(p.id)}" title="Eliminar"><i class="bi bi-trash"></i></button>
        </div>
      </td>
    </tr>
  `;
  }).join('');

  hidratarMiniaturasProductosAdmin({
    selector: '#productsTable [data-admin-prod-thumb]',
    idAttr: 'data-admin-prod-thumb',
    productos: filtered,
    placeholderSelector: '.admin-prod-placeholder',
    imgStyle: 'width:50px; height:50px; border-radius:8px; object-fit:cover;'
  });
}

if ($('#productsTable')) {
  $('#productsTable').addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('button[data-action][data-id]') : null;
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (!id) return;
    if (action === 'lotes') abrirModalLotes(id);
    else if (action === 'edit') editProduct(id);
    else if (action === 'delete') deleteProduct(id);
  });
}

if ($('#btnNuevoProductoAdmin')) {
  $('#btnNuevoProductoAdmin').addEventListener('click', () => {
    if (!validarCapacidadNuevoProductoAdmin({ mostrarToast: true })) return;
    clearForm();
    const modalEl = $('#productModal');
    if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  });
}

if ($('#adminCategoryFilter')) {
  $('#adminCategoryFilter').addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('button[data-filter]') : null;
    if (!btn) return;
    $$('#adminCategoryFilter button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentAdminCategory = btn.dataset.filter;
    renderAdminProducts();
  });
}

function limpiarProductoImagenProcesadaPendiente() {
  if (window.ImageCompressor && typeof window.ImageCompressor.revokePreview === 'function') {
    window.ImageCompressor.revokePreview(productoImagenProcesadaPendiente);
  } else if (productoImagenProcesadaPendiente && productoImagenProcesadaPendiente.previewUrl) {
    try { URL.revokeObjectURL(productoImagenProcesadaPendiente.previewUrl); } catch (_) {}
  }
  productoImagenProcesadaPendiente = null;
}

function actualizarBadgePesoImagenProducto(texto = '', clase = 'bg-secondary-subtle text-dark border') {
  const badge = $('#pImagenPesoInfo');
  if (!badge) return;
  if (!texto) {
    badge.textContent = '';
    badge.className = 'badge bg-secondary-subtle text-dark border small d-none';
    return;
  }
  badge.textContent = texto;
  badge.className = `badge ${clase} small`;
}

function extraerRutaBucketProductos(url, negocioId = null) {
  const raw = String(url || '').trim();
  if (!raw || raw.length > 500 || !/^https:\/\//i.test(raw) || raw.includes('..')) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    const baseSupa = window.SUPABASE_URL ? new URL(window.SUPABASE_URL) : null;
    if (!baseSupa || parsed.origin !== baseSupa.origin) return null;
    const prefix = '/storage/v1/object/public/productos/';
    if (!parsed.pathname.startsWith(prefix)) return null;
    const relPath = decodeURIComponent(parsed.pathname.slice(prefix.length)).replace(/^\/+/, '');
    if (!relPath || relPath.includes('..')) return null;
    if (negocioId) {
      const folder = relPath.split('/')[0].toLowerCase();
      if (folder !== String(negocioId).trim().toLowerCase()) return null;
    }
    return relPath;
  } catch (_) {
    return null;
  }
}

function obtenerKitDisenoGiroAdmin(tipoNegocio) {
  if (window.GIROS_CONFIG && typeof window.GIROS_CONFIG.obtenerKitDisenoAdmin === 'function') {
    return window.GIROS_CONFIG.obtenerKitDisenoAdmin(tipoNegocio);
  }
  return {
    primario: '#1B4D3E',
    secundario: '#D9822B',
    titulo: 'Descubre nuestros productos',
    subtitulo: 'Catálogo online',
    badge: 'Tienda Online',
    textoBtn: 'Ver Catálogo',
    icono: 'bi-shop'
  };
}

function formatearPesoArchivo(bytes) {
  if (window.ImageCompressor && typeof window.ImageCompressor.formatBytes === 'function') {
    return window.ImageCompressor.formatBytes(bytes);
  }
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

const ETIQUETA_LABELS_ADMIN = {
  mas_vendido: '🔥 Más vendido',
  oferta: '🏷️ Oferta',
  nuevo: '✨ Nuevo',
  recomendado: '⭐ Recomendado',
  edicion_limitada: '⏳ Limitado'
};

const PLANTILLAS_COPY_GIRO_ADMIN = {
  panaderia: [
    'Horneado fresco cada mañana con ingredientes seleccionados y textura irresistible.',
    'Receta artesanal de fermentación lenta, corteza dorada y miga suave.',
    'Ideal para compartir en familia o acompañar tu café favorito.'
  ],
  cafeteria: [
    'Preparado al momento con grano de especialidad recién molido y aroma intenso.',
    'Equilibrio perfecto entre cremosidad, dulzor suave y notas tostadas.',
    'Acompáñalo frío o caliente, hecho a pedido para disfrutar donde estés.'
  ],
  restaurante: [
    'Porción generosa preparada al instante con sazón casera e ingredientes frescos.',
    'Receta de la casa lista para disfrutar caliente en casa o en el trabajo.',
    'Combinación balanceada con guarniciones frescas y el toque especial del chef.'
  ],
  botica: [
    'Producto original sellado con garantía de almacenamiento seguro y envío rápido.',
    'Fórmula recomendada para el cuidado diario con respaldo de marca confiable.',
    'Presentación práctica lista para botiquín o uso personal.'
  ],
  general: [
    'Excelente relación calidad-precio con entrega rápida y atención directa por WhatsApp.',
    'Producto seleccionado por su durabilidad, acabado y preferencia de nuestros clientes.',
    'Listo para despacho hoy mismo con garantía de tienda.'
  ]
};

function renderPlantillasDescripcionGiro() {
  const wrap = $('#pDescTemplates');
  if (!wrap) return;
  const giro = String(window.negocioAdminActual?.tipo_negocio || 'general').toLowerCase();
  const lista = PLANTILLAS_COPY_GIRO_ADMIN[giro] || PLANTILLAS_COPY_GIRO_ADMIN.general;
  wrap.innerHTML = lista.map((txt, idx) =>
    `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2" data-copy-tpl="${esc(txt)}">Idea ${idx + 1}</button>`
  ).join('');
  wrap.querySelectorAll('[data-copy-tpl]').forEach(btn => {
    btn.addEventListener('click', () => {
      if ($('#pDesc')) {
        $('#pDesc').value = btn.getAttribute('data-copy-tpl') || '';
        actualizarVistaPreviaProductoAdmin();
      }
    });
  });
}

function actualizarVistaPreviaProductoAdmin() {
  const nombre = ($('#pNombre')?.value || '').trim();
  const pres = ($('#pPresentacion')?.value || '').trim();
  const desc = ($('#pDesc')?.value || '').trim();
  const precio = parseFloat($('#pPrecio')?.value || '0');
  const precioAnt = parseFloat($('#pPrecioAnterior')?.value || '0');
  const cat = ($('#pCat')?.value || '').trim() || 'Categoría';
  const etiqueta = ($('#pEtiquetaDestacada')?.value || '').trim();
  const imgSrc = $('#pPreview')?.getAttribute('src') || '';

  if ($('#pDescCount')) $('#pDescCount').textContent = `${desc.length} / 350`;

  const ahorroPct = (Number.isFinite(precio) && Number.isFinite(precioAnt) && precio > 0 && precioAnt > precio)
    ? Math.round(((precioAnt - precio) / precioAnt) * 100)
    : 0;
  if ($('#pAhorroHint')) {
    $('#pAhorroHint').textContent = ahorroPct > 0
      ? `Mostraremos -${ahorroPct}% de descuento al cliente`
      : 'Muestra % de descuento si es mayor';
  }

  if ($('#adminPreviewNombre')) $('#adminPreviewNombre').textContent = nombre || 'Nombre del producto';
  if ($('#adminPreviewCat')) $('#adminPreviewCat').textContent = cat;
  if ($('#adminPreviewDesc')) $('#adminPreviewDesc').textContent = desc || 'Tu descripción aparecerá aquí para convencer al cliente.';
  if ($('#adminPreviewPrecio')) $('#adminPreviewPrecio').textContent = Number.isFinite(precio) && precio >= 0 ? fmt(precio) : 'S/ 0.00';

  const antEl = $('#adminPreviewPrecioAnt');
  if (antEl) {
    if (ahorroPct > 0) {
      antEl.textContent = `${fmt(precioAnt)} (-${ahorroPct}%)`;
      antEl.classList.remove('d-none');
    } else {
      antEl.classList.add('d-none');
    }
  }

  const presEl = $('#adminPreviewPres');
  if (presEl) {
    if (pres) {
      presEl.textContent = pres;
      presEl.classList.remove('d-none');
    } else {
      presEl.classList.add('d-none');
    }
  }

  const promoEl = $('#adminPreviewPromo');
  if (promoEl) {
    if (etiqueta && ETIQUETA_LABELS_ADMIN[etiqueta]) {
      promoEl.textContent = ETIQUETA_LABELS_ADMIN[etiqueta];
      promoEl.classList.remove('d-none');
    } else if (ahorroPct >= 5) {
      promoEl.textContent = `-${ahorroPct}% OFF`;
      promoEl.classList.remove('d-none');
    } else {
      promoEl.classList.add('d-none');
    }
  }

  const imgTag = $('#adminPreviewImgTag');
  const phTag = $('#adminPreviewPlaceholder');
  if (imgTag && phTag) {
    if (imgSrc) {
      imgTag.src = imgSrc;
      imgTag.classList.remove('d-none');
      phTag.classList.add('d-none');
    } else {
      imgTag.removeAttribute('src');
      imgTag.classList.add('d-none');
      phTag.classList.remove('d-none');
    }
  }

  const checks = [
    { ok: nombre.length >= 4, label: 'Nombre claro y descriptivo' },
    { ok: desc.length >= 25, label: 'Descripción con beneficio (25+ caract.)' },
    { ok: Boolean(imgSrc), label: 'Foto propia del producto' },
    { ok: Boolean(pres), label: 'Presentación / peso definido' },
    { ok: Number.isFinite(precio) && precio > 0, label: 'Precio válido mayor a S/ 0.00' }
  ];
  const score = Math.round((checks.filter(c => c.ok).length / checks.length) * 100);
  const badge = $('#pCalidadBadge');
  if (badge) {
    badge.textContent = `${score}% atractivo`;
    badge.className = score >= 80
      ? 'badge rounded-pill text-bg-success'
      : (score >= 50 ? 'badge rounded-pill text-bg-warning' : 'badge rounded-pill text-bg-secondary');
  }
  const list = $('#pCalidadChecklist');
  if (list) {
    list.innerHTML = checks.map(c =>
      `<li class="mb-1 ${c.ok ? 'text-success fw-semibold' : ''}">${c.ok ? '✅' : '⬜'} ${esc(c.label)}</li>`
    ).join('');
  }
}

['#pNombre', '#pPresentacion', '#pDesc', '#pPrecio', '#pPrecioAnterior', '#pCat', '#pEtiquetaDestacada'].forEach(sel => {
  const el = $(sel);
  if (el) {
    el.addEventListener('input', actualizarVistaPreviaProductoAdmin);
    el.addEventListener('change', actualizarVistaPreviaProductoAdmin);
  }
});

async function procesarImagenProductoSegura(file) {
  if (!window.ImageCompressor || typeof window.ImageCompressor.compressToWebp !== 'function') {
    throw new Error('No se cargó el módulo de compresión de imágenes.');
  }
  return window.ImageCompressor.compressToWebp(file, {
    maxWidth: PRODUCTO_MAX_WIDTH_PX,
    maxHeight: PRODUCTO_MAX_HEIGHT_PX,
    targetMaxBytes: IMAGEN_TARGET_MAX_BYTES,
    maxInputBytes: IMAGEN_MAX_INPUT_BYTES
  });
}

window.clearForm = () => {
  editingProduct = null;
  modalProductoDesdePOS = false;
  pendingPosModalFocusId = null;
  productoImagenSeq++;
  procesandoImagenProducto = false;
  productoImagenPromise = null;
  limpiarProductoImagenProcesadaPendiente();
  actualizarBadgePesoImagenProducto('');
  if ($('#pNuevaCategoriaInput')) $('#pNuevaCategoriaInput').value = '';
  sincronizarCategoriasAdmin();
  renderPlantillasDescripcionGiro();
  $('#pId').value = ''; $('#pNombre').value = ''; $('#pDesc').value = ''; $('#pPrecio').value = '';
  if ($('#pPresentacion')) $('#pPresentacion').value = '';
  if ($('#pPrecioAnterior')) $('#pPrecioAnterior').value = '';
  if ($('#pEtiquetaDestacada')) $('#pEtiquetaDestacada').value = '';
  if ($('#pActivoSwitch')) $('#pActivoSwitch').checked = true;
  if ($('#pCat') && $('#pCat').options.length > 0) $('#pCat').selectedIndex = 0;
  if ($('#pCodigoQR')) $('#pCodigoQR').value = '';
  if ($('#pImagenUrlExterna')) $('#pImagenUrlExterna').value = '';
  const caps = obtenerCapacidadesPlanActivo();
  if ($('#pStockGroup')) $('#pStockGroup').classList.toggle('d-none', caps.lotesFefo);
  if ($('#pStock')) $('#pStock').value = '0';
  if ($('#pStockInfo')) {
    $('#pStockInfo').classList.toggle('d-none', !caps.lotesFefo);
    $('#pStockInfo').innerHTML = '<i class="bi bi-info-circle me-1"></i>El producto se creará con stock <strong>0</strong>. Luego podrás ingresar lotes desde el botón <strong>Lotes / Ingreso</strong>.';
  }
  $('#pImagen').value = '';
  $('#pPreview').removeAttribute('src');
  $('#pPreview').style.display = 'none';
  $('#modalTitle').textContent = 'Nuevo Producto';
  actualizarVistaPreviaProductoAdmin();
};

function aplicarNuevaCategoriaDesdeInput() {
  const inp = $('#pNuevaCategoriaInput');
  if (!inp) return;
  const val = String(inp.value || '').trim();
  if (!val) {
    toast('Escribe el nombre de la categoría o toca una sugerencia del giro.', 'warning');
    inp.focus();
    return;
  }
  inp.value = '';
  sincronizarCategoriasAdmin(val);
}

if ($('#btnAgregarCategoriaAdmin')) {
  $('#btnAgregarCategoriaAdmin').addEventListener('click', aplicarNuevaCategoriaDesdeInput);
}
if ($('#pNuevaCategoriaInput')) {
  $('#pNuevaCategoriaInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      aplicarNuevaCategoriaDesdeInput();
    }
  });
}

window.editProduct = (id) => {
  const negocioId = getNegocioActivoId();
  if (!negocioId) return toast('No hay negocio activo', 'danger');
  const p = allProducts.find(x => String(x.id) === String(id) && String(x.negocio_id || '') === negocioId);
  if (!p) return toast('Producto no encontrado', 'warning');
  editingProduct = p;
  modalProductoDesdePOS = false;
  pendingPosModalFocusId = null;
  productoImagenSeq++;
  procesandoImagenProducto = false;
  productoImagenPromise = null;
  limpiarProductoImagenProcesadaPendiente();
  actualizarBadgePesoImagenProducto('');
  sincronizarCategoriasAdmin(p.categoria);
  renderPlantillasDescripcionGiro();
  $('#pId').value = p.id; $('#pNombre').value = p.nombre; $('#pDesc').value = p.descripcion || ''; $('#pPrecio').value = p.precio; $('#pCat').value = p.categoria; $('#pImagen').value = '';
  if ($('#pPresentacion')) $('#pPresentacion').value = p.presentacion || '';
  if ($('#pPrecioAnterior')) $('#pPrecioAnterior').value = p.precio_anterior != null ? p.precio_anterior : '';
  if ($('#pEtiquetaDestacada')) $('#pEtiquetaDestacada').value = p.etiqueta_destacada || '';
  if ($('#pActivoSwitch')) $('#pActivoSwitch').checked = p.activo !== false;
  if ($('#pCodigoQR')) $('#pCodigoQR').value = p.codigo_qr || '';
  if ($('#pImagenUrlExterna')) $('#pImagenUrlExterna').value = '';
  const caps = obtenerCapacidadesPlanActivo();
  if ($('#pStockGroup')) $('#pStockGroup').classList.toggle('d-none', caps.lotesFefo);
  if ($('#pStock')) $('#pStock').value = String(Math.max(0, parseInt(p.stock ?? 0, 10) || 0));
  if ($('#pStockInfo')) {
    $('#pStockInfo').classList.toggle('d-none', !caps.lotesFefo);
    $('#pStockInfo').innerHTML = `<i class="bi bi-boxes me-1"></i>El stock se gestiona desde el botón <strong>Lotes</strong> (Stock actual: <strong>${esc(p.stock ?? 0)} u.</strong>).`;
  }
  if (p.imagen_url) { $('#pPreview').src = p.imagen_url; $('#pPreview').style.display = 'block'; }
  else { $('#pPreview').removeAttribute('src'); $('#pPreview').style.display = 'none'; }
  actualizarVistaPreviaProductoAdmin();
  $('#modalTitle').textContent = 'Editar Producto'; bootstrap.Modal.getOrCreateInstance($('#productModal')).show();
};

function generarCodigoQRUnico() {
  const existentes = new Set(allProducts.map(p => String(p.codigo_qr || '').trim().toUpperCase()));
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let intento = 0; intento < 50; intento++) {
    let sufijo = '';
    for (let i = 0; i < 4; i++) sufijo += chars[Math.floor(Math.random() * chars.length)];
    const candidato = `PROD-${sufijo}`;
    if (!existentes.has(candidato)) return candidato;
  }
  return `PROD-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

if ($('#btnGenerarQR')) {
  $('#btnGenerarQR').addEventListener('click', () => {
    if ($('#pCodigoQR')) {
      $('#pCodigoQR').value = generarCodigoQRUnico();
    }
  });
}

window.deleteProduct = async (id) => {
  if (!confirm('¿Eliminar producto?')) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId) return toast('Error: No hay negocio activo', 'danger');
  const prodLocal = allProducts.find(p => String(p.id) === String(id) && String(p.negocio_id || '') === negocioId);
  const { data: delRows, error } = await supabaseClient
    .from('productos')
    .delete()
    .eq('id', id)
    .eq('negocio_id', negocioId)
    .select('id, imagen_url');

  if (error) { console.error(error); return toast('No se pudo eliminar: ' + (error.message || ''), 'danger'); }
  if (!delRows || delRows.length === 0) return toast('No se encontró el producto en este negocio', 'warning');

  const imagenUrlBorrada = delRows[0].imagen_url || prodLocal?.imagen_url || null;
  const storagePath = extraerRutaBucketProductos(imagenUrlBorrada, negocioId);
  if (storagePath) {
    try {
      const { error: remErr } = await supabaseClient.storage.from('productos').remove([storagePath]);
      if (remErr) {
        console.warn('No se pudo eliminar la foto del producto en Storage:', remErr);
      }
    } catch (remThrown) {
      console.warn('Excepción eliminando foto del producto en Storage:', remThrown);
    }
  }

  loadProducts(); toast('Producto eliminado');
};

$('#pImagen').addEventListener('change', async (e) => {
  const input = e.target;
  const file = input.files && input.files[0];
  const seq = ++productoImagenSeq;

  if (!file) {
    limpiarProductoImagenProcesadaPendiente();
    actualizarBadgePesoImagenProducto('');
    const fallbackUrl = editingProduct?.imagen_url || $('#pImagenUrlExterna')?.value?.trim() || '';
    if (fallbackUrl) {
      $('#pPreview').src = fallbackUrl;
      $('#pPreview').style.display = 'block';
    } else {
      $('#pPreview').removeAttribute('src');
      $('#pPreview').style.display = 'none';
    }
    actualizarVistaPreviaProductoAdmin();
    return;
  }

  procesandoImagenProducto = true;
  actualizarBadgePesoImagenProducto('Optimizando a WebP (< 150 KB)...', 'bg-info-subtle text-dark border border-info-subtle');

  const tarea = procesarImagenProductoSegura(file);
  productoImagenPromise = tarea;

  try {
    const procesada = await tarea;
    if (seq !== productoImagenSeq) {
      if (window.ImageCompressor) window.ImageCompressor.revokePreview(procesada);
      return;
    }

    limpiarProductoImagenProcesadaPendiente();
    productoImagenProcesadaPendiente = procesada;
    $('#pPreview').src = procesada.previewUrl;
    $('#pPreview').style.display = 'block';
    actualizarVistaPreviaProductoAdmin();
    actualizarBadgePesoImagenProducto(
      `${formatearPesoArchivo(procesada.originalBytes)} → ${formatearPesoArchivo(procesada.bytes)} (${procesada.ext.toUpperCase()} · ${procesada.width}×${procesada.height} px)`,
      'bg-success-subtle text-success border border-success-subtle'
    );
  } catch (err) {
    if (seq !== productoImagenSeq) return;
    limpiarProductoImagenProcesadaPendiente();
    input.value = '';
    const fallbackUrl = editingProduct?.imagen_url || $('#pImagenUrlExterna')?.value?.trim() || '';
    if (fallbackUrl) {
      $('#pPreview').src = fallbackUrl;
      $('#pPreview').style.display = 'block';
    } else {
      $('#pPreview').removeAttribute('src');
      $('#pPreview').style.display = 'none';
    }
    actualizarVistaPreviaProductoAdmin();
    const msg = err?.message || 'Imagen no válida.';
    actualizarBadgePesoImagenProducto('Archivo rechazado', 'bg-danger-subtle text-danger border border-danger-subtle');
    toast(msg, 'danger');
  } finally {
    if (productoImagenPromise === tarea) {
      productoImagenPromise = null;
      procesandoImagenProducto = false;
    }
  }
});

$('#btnSaveProduct').addEventListener('click', async () => {
  const negocioId = getNegocioActivoId();
  if (!negocioId) return toast('No hay sesión de negocio activa.', 'danger');
  if (editingProduct && editingProduct.negocio_id && String(editingProduct.negocio_id) !== negocioId) {
    return toast('El producto no pertenece al negocio activo.', 'danger');
  }
  const id = $('#pId').value, nombre = $('#pNombre').value.trim(), desc = $('#pDesc').value.trim();
  const presentacion = String($('#pPresentacion')?.value || '').trim() || null;
  const etiqueta_destacada = String($('#pEtiquetaDestacada')?.value || '').trim() || null;
  const activo = $('#pActivoSwitch') ? $('#pActivoSwitch').checked : true;
  const rawPrecioAnt = String($('#pPrecioAnterior')?.value || '').trim();
  const parsedPrecioAnt = rawPrecioAnt ? parseFloat(rawPrecioAnt) : null;
  const precio_anterior = (parsedPrecioAnt && !isNaN(parsedPrecioAnt) && parsedPrecioAnt > 0) ? Number(parsedPrecioAnt.toFixed(2)) : null;

  const catInputExtra = String($('#pNuevaCategoriaInput')?.value || '').trim();
  if (catInputExtra) {
    sincronizarCategoriasAdmin(catInputExtra);
    if ($('#pNuevaCategoriaInput')) $('#pNuevaCategoriaInput').value = '';
  }
  const precio = parseFloat($('#pPrecio').value), cat = String($('#pCat').value || '').trim();
  const codigo_qr = $('#pCodigoQR') ? ($('#pCodigoQR').value.trim() || null) : null;
  const urlExterna = $('#pImagenUrlExterna') ? $('#pImagenUrlExterna').value.trim() : '';
  if (!nombre || isNaN(precio) || precio <= 0) return toast('Ingresa un nombre y un precio mayor a 0.', 'warning');
  if (!cat) return toast('Selecciona una categoría existente o escribe una nueva.', 'warning');
  if (!id && !validarCapacidadNuevoProductoAdmin({ mostrarToast: true })) return;

  const caps = obtenerCapacidadesPlanActivo();
  let stockManual = 0;
  if (!caps.lotesFefo) {
    stockManual = parseInt($('#pStock')?.value ?? '0', 10);
    if (isNaN(stockManual) || stockManual < 0) {
      return toast('Ingresa un stock válido (entero igual o mayor a 0).', 'warning');
    }
  }

  const btn = $('#btnSaveProduct'); btn.textContent = 'Guardando...'; btn.disabled = true;
  const oldImageUrl = id && editingProduct ? editingProduct.imagen_url : null;
  const oldStoragePath = oldImageUrl ? extraerRutaBucketProductos(oldImageUrl, negocioId) : null;
  let newUploadedPath = null;
  let dbSaved = false;
  let imagen_url = editingProduct
    ? editingProduct.imagen_url
    : (/^https:\/\//i.test(urlExterna) ? urlExterna : null);

  try {
    if (procesandoImagenProducto && productoImagenPromise) {
      await productoImagenPromise.catch(() => {});
    }

    const file = $('#pImagen').files[0];
    let imagenParaSubir = productoImagenProcesadaPendiente;
    if (!imagenParaSubir && file) {
      imagenParaSubir = await procesarImagenProductoSegura(file);
      limpiarProductoImagenProcesadaPendiente();
      productoImagenProcesadaPendiente = imagenParaSubir;
    }

    if (imagenParaSubir && imagenParaSubir.blob) {
      const randomPart = (window.crypto && typeof window.crypto.randomUUID === 'function')
        ? window.crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
      const path = `${negocioId}/prod-${Date.now()}-${randomPart}.${imagenParaSubir.ext}`;
      const { error: err } = await supabaseClient.storage.from('productos').upload(path, imagenParaSubir.blob, {
        contentType: imagenParaSubir.mime,
        cacheControl: '3600',
        upsert: false
      });
      if (err) throw err;
      newUploadedPath = path;
      const { data } = supabaseClient.storage.from('productos').getPublicUrl(path);
      imagen_url = data.publicUrl;
    }
    const payload = { 
      nombre, 
      descripcion: desc,
      presentacion,
      precio,
      precio_anterior,
      etiqueta_destacada,
      activo,
      codigo_qr,
      categoria: cat, 
      imagen_url,
      negocio_id: negocioId 
    };
    if (!caps.lotesFefo) {
      payload.stock = stockManual;
    } else if (!id) {
      // Productos nuevos con Lotes habilitado inician con stock 0 (el stock se incrementa vía Lotes)
      payload.stock = 0;
    }

    const { data: savedRows, error: dbErr } = id 
      ? await supabaseClient.from('productos').update(payload).eq('id', id).eq('negocio_id', negocioId).select() 
      : await supabaseClient.from('productos').insert(payload).select();

    if (dbErr) {
      if (dbErr.code === '23505') {
        throw new Error('Ya existe otro producto con ese código QR en tu negocio.');
      }
      if (dbErr.code === '42501') {
        throw new Error(`Tu ${caps.label} alcanzó el límite permitido o no autoriza esta operación.`);
      }
      throw dbErr;
    }

    dbSaved = true;

    if (oldStoragePath && newUploadedPath && oldStoragePath !== newUploadedPath) {
      try {
        const { error: remOldErr } = await supabaseClient.storage.from('productos').remove([oldStoragePath]);
        if (remOldErr) {
          console.warn('No se pudo eliminar la foto anterior del producto en Storage:', remOldErr);
        }
      } catch (remOldThrown) {
        console.warn('Excepción eliminando foto anterior del producto en Storage:', remOldThrown);
      }
    }

    limpiarProductoImagenProcesadaPendiente();
    actualizarBadgePesoImagenProducto('');

    const creadoDesdePOS = modalProductoDesdePOS && !id;
    const productoGuardado = (savedRows && savedRows[0]) || { ...payload };
    modalProductoDesdePOS = false;
    pendingPosModalFocusId = null;

    const modalInst = bootstrap.Modal.getInstance($('#productModal')) || bootstrap.Modal.getOrCreateInstance($('#productModal'));
    modalInst.hide();

    await loadProducts();
    toast('Producto guardado ✅');

    // Hook post-guardado POS: agregar 1 unidad al carrito físico si tiene stock > 0 y reactivar escáner
    if (creadoDesdePOS) {
      const productoParaCarrito = allProducts.find(p => String(p.id) === String(productoGuardado.id))
        || (codigo_qr ? allProducts.find(p => String(p.codigo_qr || '') === String(codigo_qr)) : null)
        || productoGuardado;

      if (productoParaCarrito && productoParaCarrito.id) {
        if (Number(productoParaCarrito.stock ?? 0) > 0) {
          agregarProductoAlCarritoPOS(productoParaCarrito, true);
        } else {
          toast(`"${productoParaCarrito.nombre}" guardado con stock 0. Ingresa un lote desde Productos → Lotes / Ingreso para venderlo.`, 'warning');
        }
      }
      if ($('#posManualInput')) $('#posManualInput').value = '';
      await reanudarEscanerPOS();
    }
  } catch (error) {
    if (!dbSaved && newUploadedPath) {
      try {
        await supabaseClient.storage.from('productos').remove([newUploadedPath]);
      } catch (_) {}
    }
    toast("Error al guardar: " + error.message, 'danger');
  } finally { btn.textContent = 'Guardar producto'; btn.disabled = false; }
});

// =============================================================================
// LÓGICA DE CIERRE DE CAJA
// =============================================================================
async function renderCaja() {
  const orders = filterByPeriod(allOrders, currentCajaPeriod);
  const pendientesOrders = orders.filter(o => o.estado === 'pendiente');
  const validOrders = orders.filter(o => o.estado !== 'cancelado' && o.estado !== 'pendiente');

  const pendientesAviso = $('#cajaPendientesAviso');
  if (pendientesAviso) {
    if (pendientesOrders.length > 0) {
      const montoPend = pendientesOrders.reduce((s, o) => s + Number(o.total || 0), 0);
      pendientesAviso.textContent = `⏳ ${pendientesOrders.length} pedido(s) pendiente(s) por verificar (${fmt(montoPend)}) no sumados aún al cierre.`;
      pendientesAviso.classList.remove('d-none');
    } else {
      pendientesAviso.textContent = '';
      pendientesAviso.classList.add('d-none');
    }
  }

  let totalEfectivo = 0, countEfectivo = 0;
  let totalYape = 0, countYape = 0;
  let totalBanco = 0, countBanco = 0;

  validOrders.forEach(o => {
    const monto = Number(o.total);
    const metodo = o.metodo_pago.toLowerCase();

    if (metodo.includes('contra entrega') || metodo.includes('efectivo')) {
      totalEfectivo += monto; countEfectivo++;
    } else if (metodo.includes('yape') || metodo.includes('plin')) {
      totalYape += monto; countYape++;
    } else if (metodo.includes('bcp') || metodo.includes('bbva') || metodo.includes('transferencia') || metodo.includes('tarjeta')) {
      totalBanco += monto; countBanco++;
    }
  });

  $('#cajaEfectivo').textContent = fmt(totalEfectivo);
  $('#cajaEfectivoCount').textContent = `${countEfectivo} pedidos`;
  $('#cajaYape').textContent = fmt(totalYape);
  $('#cajaYapeCount').textContent = `${countYape} pedidos`;
  $('#cajaBanco').textContent = fmt(totalBanco);
  $('#cajaBancoCount').textContent = `${countBanco} pedidos`;

  const elDigital = document.getElementById('cajaTotalDigital');
  if (elDigital) elDigital.textContent = fmt(totalYape + totalBanco);

  const resumenGastosCaja = calcularResumenFinancieroPeriodo(currentCajaPeriod);
  if ($('#cajaExtraIngresos')) $('#cajaExtraIngresos').textContent = fmt(resumenGastosCaja.ingresosExtraTotal);
  if ($('#cajaTotalGastos')) $('#cajaTotalGastos').textContent = fmt(resumenGastosCaja.egresosTotal);
  if ($('#cajaEfectivoNeto')) $('#cajaEfectivoNeto').textContent = fmt(resumenGastosCaja.efectivoNeto);
  if ($('#cajaSaldoNetoTotal')) $('#cajaSaldoNetoTotal').textContent = fmt(resumenGastosCaja.saldoNeto);

  const tabCajaEl = $('#tabCaja');
  if (tabCajaEl && tabCajaEl.classList.contains('d-none')) return;

  if (!validOrders.length) {
    $('#cajaTableBody').innerHTML = '<tr><td colspan="6" class="text-center text-muted py-4">No hay movimientos en este período.</td></tr>';
    return;
  }

  const sorted = [...validOrders].sort((a,b) => new Date(b.fecha) - new Date(a.fecha));
  const negocioIdRender = getNegocioActivoId();
  const seq = ++cajaRenderSeq;
  const signedUrls = await obtenerUrlsFirmadasLote(sorted.map(o => o.comprobante_url), negocioIdRender);
  if (seq !== cajaRenderSeq || getNegocioActivoId() !== negocioIdRender) return;

  $('#cajaTableBody').innerHTML = sorted.map((o, idx) => {
    const hora = new Date(o.fecha).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
    const signedHref = safeUrl(signedUrls[idx]);
    return `
      <tr>
        <td><span class="badge bg-dark">#${esc(o.numero_pedido)}</span></td>
        <td>${hora}</td>
        <td>${esc(o.cliente_nombre)}</td>
        <td><span class="badge bg-secondary">${esc(o.metodo_pago)}</span></td>
        <td class="text-end fw-bold">${fmt(o.total)}</td>
        <td class="text-center">
          ${signedHref ? `<a href="${signedHref}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-primary"><i class="bi bi-image"></i></a>` : '<span class="text-muted small">Sin foto</span>'}
        </td>
      </tr>
    `;
  }).join('');
}

$$('#cajaPeriodFilter button').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('#cajaPeriodFilter button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentCajaPeriod = btn.dataset.period;
    renderCaja();
  });
});

// =============================================================================
// FUNCIÓN PARA IMPRIMIR EL CIERRE DE CAJA (BOUCHER)
// =============================================================================
function imprimirCierreCaja() {
  if (!getNegocioActivoId()) return toast('No hay negocio activo', 'danger');
  const orders = filterByPeriod(allOrders, currentCajaPeriod);
  const validOrders = orders.filter(o => o.estado !== 'cancelado' && o.estado !== 'pendiente');

  let totalEfectivo = 0, countEfectivo = 0;
  let totalYape = 0, countYape = 0;
  let totalBanco = 0, countBanco = 0;
  let totalGeneral = 0;

  validOrders.forEach(o => {
    const monto = Number(o.total);
    const metodo = o.metodo_pago.toLowerCase();
    totalGeneral += monto;

    if (metodo.includes('contra entrega') || metodo.includes('efectivo')) {
      totalEfectivo += monto; countEfectivo++;
    } else if (metodo.includes('yape') || metodo.includes('plin')) {
      totalYape += monto; countYape++;
    } else if (metodo.includes('bcp') || metodo.includes('bbva') || metodo.includes('transferencia') || metodo.includes('tarjeta')) {
      totalBanco += monto; countBanco++;
    }
  });

  // Formatear el texto del período
  let textoPeriodo = 'Hoy';
  if (currentCajaPeriod === 'semana') textoPeriodo = 'Esta Semana';
  if (currentCajaPeriod === 'mes') textoPeriodo = 'Este Mes';
  const fechaActual = new Date().toLocaleString('es-PE');
  const nombreNegocio = (window.negocioAdminActual && window.negocioAdminActual.nombre)
    ? String(window.negocioAdminActual.nombre).trim()
    : 'Mi Negocio';

  // Construir el HTML del boucher
  const ventanaImpresion = window.open('', '_blank');
  if (!ventanaImpresion) return toast('Permite ventanas emergentes para imprimir el cierre', 'warning');
  ventanaImpresion.document.write(`
    <html>
      <head>
        <title>Cierre de Caja - ${esc(nombreNegocio)}</title>
        <style>
          body { font-family: 'Courier New', Courier, monospace; padding: 20px; max-width: 400px; margin: auto; }
          .header { text-align: center; border-bottom: 2px dashed #000; padding-bottom: 10px; margin-bottom: 15px; }
          .header h2 { margin: 0; font-size: 18px; }
          .header p { margin: 5px 0; font-size: 12px; }
          .info { font-size: 12px; margin-bottom: 15px; }
          .box { border: 1px solid #000; padding: 10px; margin-bottom: 10px; font-size: 12px; }
          .box h4 { margin: 0 0 5px 0; font-size: 13px; }
          .total-general { font-size: 16px; font-weight: bold; text-align: right; border-top: 2px dashed #000; padding-top: 10px; margin-top: 10px; }
          .total-digital { font-size: 14px; font-weight: bold; text-align: right; margin-top: 5px; color: #198754; }
          table { width: 100%; font-size: 10px; border-collapse: collapse; margin-top: 10px; }
          th { text-align: left; border-bottom: 1px solid #000; padding-bottom: 3px; }
          td { padding: 3px 0; }
          .footer { text-align: center; font-size: 10px; margin-top: 20px; border-top: 2px dashed #000; padding-top: 10px; }
          @media print { body { padding: 0; } }
        </style>
      </head>
      <body>
        <div class="header">
          <h2>${esc(nombreNegocio.toUpperCase())}</h2>
          <p>CIERRE DE CAJA</p>
        </div>
        
        <div class="info">
          <strong>Fecha de Emisión:</strong> ${fechaActual}<br>
          <strong>Período:</strong> ${textoPeriodo}<br>
          <strong>Total Pedidos Válidos:</strong> ${validOrders.length}
        </div>

        <div class="box">
          <h4>💵 EFECTIVO (Contra entrega)</h4>
          <div>Pedidos: ${countEfectivo}</div>
          <div><strong>Total: S/ ${totalEfectivo.toFixed(2)}</strong></div>
        </div>

        <div class="box">
          <h4>📱 YAPE / PLIN</h4>
          <div>Pedidos: ${countYape}</div>
          <div><strong>Total: S/ ${totalYape.toFixed(2)}</strong></div>
        </div>

        <div class="box">
          <h4>🏦 TRANSFERENCIAS (BCP / BBVA)</h4>
          <div>Pedidos: ${countBanco}</div>
          <div><strong>Total: S/ ${totalBanco.toFixed(2)}</strong></div>
        </div>

        <div class="total-general">
          VENTAS BRUTAS: S/ ${totalGeneral.toFixed(2)}
        </div>

        <div class="total-digital">
          TOTAL DIGITAL (Yape + Banco): S/ ${(totalYape + totalBanco).toFixed(2)}
        </div>

        ${(() => {
          const fin = calcularResumenFinancieroPeriodo(currentCajaPeriod);
          return `
            <div class="box" style="margin-top: 10px;">
              <h4>📒 CONTROL DE GASTOS E INGRESOS EXTRA</h4>
              <div>Ingresos en pista/extra (+): S/ ${fin.ingresosExtraTotal.toFixed(2)}</div>
              <div>Gastos del período (−): S/ ${fin.egresosTotal.toFixed(2)}</div>
              <div>Efectivo neto en mano: S/ ${fin.efectivoNeto.toFixed(2)}</div>
              <div><strong>QUEDA LIBRE (NETO): S/ ${fin.saldoNeto.toFixed(2)}</strong></div>
            </div>
          `;
        })()}

        <table>
          <tr><th>Pedido</th><th>Hora</th><th>Monto</th></tr>
          ${validOrders.map(o => {
            const hora = new Date(o.fecha).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
            return `<tr><td>#${o.numero_pedido}</td><td>${hora}</td><td>S/ ${Number(o.total).toFixed(2)}</td></tr>`;
          }).join('')}
        </table>

        <div class="footer">
          Generado por el Sistema de ${esc(nombreNegocio)}<br>
          ¡Gracias por su trabajo hoy!
        </div>
      </body>
    </html>
  `);
  ventanaImpresion.document.close();
  try {
    ventanaImpresion.focus();
    setTimeout(() => { try { ventanaImpresion.print(); } catch (_) {} }, 150);
  } catch (_) {}
}

if ($('#btnImprimirCaja')) {
  $('#btnImprimirCaja').addEventListener('click', imprimirCierreCaja);
}

// =============================================================================
// MÓDULO POS FÍSICO, ESCÁNER QR Y VALIDACIÓN DE STOCK
// =============================================================================
function setEstadoEscanerPOS(mensaje, alertTipo = 'secondary', badgeTexto = null, badgeClase = 'bg-secondary') {
  const statusEl = $('#posScannerStatus');
  if (statusEl) {
    statusEl.className = `alert alert-${alertTipo} small py-2 mb-3`;
    statusEl.textContent = mensaje;
  }
  const badgeEl = $('#posScannerBadge');
  if (badgeEl && badgeTexto) {
    badgeEl.className = `badge ${badgeClase} rounded-pill px-3 py-2`;
    badgeEl.textContent = badgeTexto;
  }
}

function actualizarSugerenciasPOS() {
  const datalist = $('#posProductSuggestions');
  if (!datalist) return;
  datalist.innerHTML = allProducts
    .map(p => {
      const qrOpt = p.codigo_qr ? `<option value="${esc(p.codigo_qr)}">${esc(p.nombre)} (Stock: ${esc(p.stock ?? 0)})</option>` : '';
      const nomOpt = `<option value="${esc(p.nombre)}">${p.codigo_qr ? esc(p.codigo_qr) + ' · ' : ''}Stock: ${esc(p.stock ?? 0)}</option>`;
      return qrOpt + nomOpt;
    })
    .join('');
}

function reproducirBeepPOS() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!posAudioCtx) posAudioCtx = new AudioCtx();
    if (posAudioCtx.state === 'suspended') {
      posAudioCtx.resume();
    }
    const ahora = posAudioCtx.currentTime;
    const osc = posAudioCtx.createOscillator();
    const gain = posAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ahora);
    gain.gain.setValueAtTime(0.15, ahora);
    gain.gain.exponentialRampToValueAtTime(0.001, ahora + 0.12);
    osc.connect(gain);
    gain.connect(posAudioCtx.destination);
    osc.start(ahora);
    osc.stop(ahora + 0.12);
  } catch (e) {
    console.warn('No se pudo reproducir beep:', e);
  }
}

function crearInstanciaEscanerPOS() {
  if (typeof Html5QrcodeSupportedFormats !== 'undefined') {
    const formatos = [
      Html5QrcodeSupportedFormats.QR_CODE,
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.EAN_8,
      Html5QrcodeSupportedFormats.UPC_A,
      Html5QrcodeSupportedFormats.UPC_E,
      Html5QrcodeSupportedFormats.CODE_128
    ].filter(f => f !== undefined);

    if (formatos.length > 0) {
      return new Html5Qrcode('reader', { formatsToSupport: formatos, verbose: false });
    }
  }
  return new Html5Qrcode('reader');
}

async function iniciarEscanerPOS() {
  if (!obtenerCapacidadesPlanActivo().posFisico) {
    toast('POS Físico requiere Plan Pro o Enterprise.', 'warning');
    return;
  }
  if (escanerActivo || escanerTransicionando) return;
  if (typeof Html5Qrcode === 'undefined') {
    setEstadoEscanerPOS(
      'No se pudo cargar la librería de escáner QR/barras. Usa el ingreso manual como respaldo.',
      'warning',
      'Escáner no disponible',
      'bg-warning text-dark'
    );
    return;
  }

  escanerTransicionando = true;
  setEstadoEscanerPOS('Solicitando permiso de cámara trasera...', 'info', 'Iniciando...', 'bg-info text-dark');

  try {
    if (!html5QrCode) {
      html5QrCode = crearInstanciaEscanerPOS();
    }

    await html5QrCode.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 260, height: 180 } },
      onPosScanSuccess,
      () => {}
    );

    escanerActivo = true;
    camaraPausadaPorModal = false;
    setEstadoEscanerPOS(
      'Cámara activa. Apunta un código QR o código de barras dentro del recuadro.',
      'success',
      'Escáner activo',
      'bg-success'
    );

    // Si el usuario cambió de pestaña mientras esperaba permisos, liberar el hardware
    const tabPos = $('#tabPOS');
    if (tabPos && tabPos.classList.contains('d-none')) {
      escanerTransicionando = false;
      await detenerEscanerPOS();
      return;
    }
  } catch (err) {
    escanerActivo = false;
    camaraPausadaPorModal = false;
    const errMsg = String(err?.message || err || '');
    const errName = String(err?.name || '');
    let detalle = 'No se pudo iniciar la cámara. Usa el ingreso manual como respaldo.';
    if (/NotAllowedError|Permission/i.test(errName + ' ' + errMsg)) {
      detalle = 'Permiso de cámara denegado. Habilítalo en tu navegador o usa el ingreso manual.';
    } else if (/NotFoundError|OverconstrainedError|Requested device not found/i.test(errName + ' ' + errMsg)) {
      detalle = 'No se encontró cámara disponible en este dispositivo. Usa el ingreso manual.';
    }
    console.warn('Error al iniciar cámara POS:', err);
    setEstadoEscanerPOS(detalle, 'warning', 'Sin cámara', 'bg-warning text-dark');
  } finally {
    escanerTransicionando = false;
  }
}

async function detenerEscanerPOS() {
  posLookupEnCurso = false;
  camaraPausadaPorModal = false;
  modalProductoDesdePOS = false;
  pendingPosModalFocusId = null;
  mostrarLoaderCatalogoGlobalPOS(false);
  if (!html5QrCode || !escanerActivo) return;
  escanerTransicionando = true;
  try {
    await html5QrCode.stop();
    try { html5QrCode.clear(); } catch (_) {}
  } catch (err) {
    console.warn('Error al detener la cámara POS:', err);
  } finally {
    escanerActivo = false;
    escanerTransicionando = false;
    setEstadoEscanerPOS('Cámara detenida al salir del POS.', 'secondary', 'Cámara inactiva', 'bg-secondary');
  }
}

function pausarEscanerPOS() {
  if (!html5QrCode || !escanerActivo || camaraPausadaPorModal) return;
  try {
    if (typeof html5QrCode.pause === 'function') {
      html5QrCode.pause(true);
    }
    camaraPausadaPorModal = true;
    setEstadoEscanerPOS('Escáner pausado mientras completas el registro...', 'info', 'En pausa', 'bg-info text-dark');
  } catch (err) {
    console.warn('No se pudo pausar el escáner POS:', err);
    camaraPausadaPorModal = true;
  }
}

async function reanudarEscanerPOS() {
  if (!camaraPausadaPorModal) return;
  camaraPausadaPorModal = false;

  const tabPos = $('#tabPOS');
  if (!html5QrCode || !escanerActivo || !tabPos || tabPos.classList.contains('d-none')) {
    return;
  }

  try {
    if (typeof html5QrCode.resume === 'function') {
      html5QrCode.resume();
    }
    setEstadoEscanerPOS(
      'Cámara activa. Apunta un código QR o código de barras dentro del recuadro.',
      'success',
      'Escáner activo',
      'bg-success'
    );
  } catch (err) {
    console.warn('No se pudo reanudar el escáner POS:', err);
  }
}

function mostrarLoaderCatalogoGlobalPOS(visible) {
  const loader = $('#posLookupLoader');
  if (!loader) return;
  if (visible) {
    loader.classList.remove('d-none');
    loader.classList.add('d-flex');
  } else {
    loader.classList.add('d-none');
    loader.classList.remove('d-flex');
  }
}

function normalizarTextoComparacionPOS(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatearNombreOpenFoodFacts(product) {
  if (!product) return '';
  const nombreBase = String(product.product_name_es || product.product_name || '').trim();
  const marcaRaw = String(product.brands || '')
    .split(',')
    .map(b => b.trim())
    .find(Boolean) || '';

  if (!nombreBase) return marcaRaw;
  if (!marcaRaw) return nombreBase;

  const nombreNorm = normalizarTextoComparacionPOS(nombreBase);
  const marcaNorm = normalizarTextoComparacionPOS(marcaRaw);
  if (!marcaNorm) return nombreBase;

  if (nombreNorm.includes(marcaNorm)) return nombreBase;

  const palabrasNombre = new Set(nombreNorm.split(' ').filter(Boolean));
  const palabrasMarca = marcaNorm.split(' ').filter(w => w.length >= 2);
  if (palabrasMarca.length > 0 && palabrasMarca.every(w => palabrasNombre.has(w))) {
    return nombreBase;
  }

  return `${nombreBase} - ${marcaRaw}`;
}

async function buscarEnCatalogoGlobalPOS(codigo) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(codigo)}.json`;
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok) return { encontrado: false, errorRed: true, nombre: '', imagenUrl: '' };

    const data = await resp.json();
    if (data && data.status === 1 && data.product) {
      const nombre = formatearNombreOpenFoodFacts(data.product);
      const rawImg = String(data.product.image_front_url || data.product.image_url || '').trim();
      const imagenUrl = /^https:\/\//i.test(rawImg)
        ? rawImg
        : (/^http:\/\//i.test(rawImg) ? rawImg.replace(/^http:\/\//i, 'https://') : '');

      if (nombre || imagenUrl) {
        return { encontrado: true, errorRed: false, nombre: nombre || codigo, imagenUrl };
      }
    }
    return { encontrado: false, errorRed: false, nombre: '', imagenUrl: '' };
  } catch (err) {
    console.warn('Error o timeout consultando Open Food Facts:', err);
    return { encontrado: false, errorRed: true, nombre: '', imagenUrl: '' };
  } finally {
    clearTimeout(timeoutId);
  }
}

function confirmarRegistroGlobalPOS({ codigo, encontrado, nombre, imagenUrl }) {
  const modalEl = $('#posGlobalLookupModal');
  if (!modalEl || typeof bootstrap === 'undefined' || !bootstrap.Modal) {
    const msg = encontrado
      ? `Producto detectado en catálogo global: "${nombre}". ¿Deseas agregarlo a tu inventario?`
      : `El código "${codigo}" no existe en tu inventario ni en el catálogo global. ¿Deseas registrarlo desde cero?`;
    return Promise.resolve(confirm(msg));
  }

  const titleEl = $('#posLookupModalTitle');
  const msgEl = $('#posLookupMessage');
  const codeEl = $('#posLookupCodeBadge');
  const imgEl = $('#posLookupImg');
  const btnConfirm = $('#btnPosLookupConfirm');
  const btnCancel = $('#btnPosLookupCancel');
  const btnClose = $('#btnPosLookupClose');

  if (titleEl) {
    titleEl.innerHTML = encontrado
      ? '<i class="bi bi-globe2 me-2 text-info"></i>Producto detectado en catálogo global'
      : '<i class="bi bi-upc-scan me-2 text-warning"></i>Producto no registrado';
  }
  if (msgEl) {
    msgEl.innerHTML = encontrado
      ? `Producto detectado en catálogo global: <strong>${esc(nombre)}</strong>. ¿Deseas agregarlo a tu inventario?`
      : `El código <strong>${esc(codigo)}</strong> no existe en tu inventario ni en el catálogo global. ¿Deseas registrarlo desde cero?`;
  }
  if (codeEl) codeEl.textContent = `Código: ${codigo}`;
  if (imgEl) {
    if (imagenUrl && /^https:\/\//i.test(imagenUrl)) {
      imgEl.src = imagenUrl;
      imgEl.classList.remove('d-none');
    } else {
      imgEl.removeAttribute('src');
      imgEl.classList.add('d-none');
    }
  }
  if (btnConfirm) {
    btnConfirm.className = encontrado ? 'btn btn-sm btn-success fw-bold' : 'btn btn-sm btn-primary fw-bold';
    btnConfirm.textContent = encontrado ? 'Agregar al inventario' : 'Registrar desde cero';
  }

  return new Promise((resolve) => {
    let resuelto = false;
    let aceptado = false;
    const modalInst = bootstrap.Modal.getOrCreateInstance(modalEl);

    const cleanup = () => {
      if (btnConfirm) btnConfirm.removeEventListener('click', onConfirm);
      if (btnCancel) btnCancel.removeEventListener('click', onCancel);
      if (btnClose) btnClose.removeEventListener('click', onCancel);
      modalEl.removeEventListener('hidden.bs.modal', onHidden);
    };

    const finish = (ok) => {
      if (resuelto) return;
      resuelto = true;
      cleanup();
      resolve(ok);
    };

    const onConfirm = () => {
      aceptado = true;
      modalInst.hide();
    };
    const onCancel = () => {
      aceptado = false;
      modalInst.hide();
    };
    const onHidden = () => {
      finish(aceptado);
    };

    if (btnConfirm) btnConfirm.addEventListener('click', onConfirm);
    if (btnCancel) btnCancel.addEventListener('click', onCancel);
    if (btnClose) btnClose.addEventListener('click', onCancel);
    modalEl.addEventListener('hidden.bs.modal', onHidden);

    modalInst.show();
  });
}

function abrirModalProductoDesdePOS({ codigo_qr, nombre, imagen_url }) {
  if (!validarCapacidadNuevoProductoAdmin({ mostrarToast: true })) {
    reanudarEscanerPOS().catch(() => {});
    return;
  }
  clearForm();
  modalProductoDesdePOS = true;

  if ($('#pCodigoQR')) $('#pCodigoQR').value = codigo_qr || '';
  if ($('#pNombre')) $('#pNombre').value = nombre || '';

  if (imagen_url && /^https:\/\//i.test(imagen_url)) {
    if ($('#pImagenUrlExterna')) $('#pImagenUrlExterna').value = imagen_url;
    if ($('#pPreview')) {
      $('#pPreview').src = imagen_url;
      $('#pPreview').style.display = 'block';
    }
  }

  if ($('#modalTitle')) {
    $('#modalTitle').textContent = nombre ? 'Nuevo Producto (Catálogo Global)' : 'Nuevo Producto (POS)';
  }

  pendingPosModalFocusId = nombre ? '#pPrecio' : '#pNombre';
  const modalEl = $('#productModal');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
}

async function manejarCodigoNoEncontradoEnPOS(codigo) {
  const codigoLimpio = String(codigo || '').trim();
  if (!codigoLimpio || posLookupEnCurso) return;

  posLookupEnCurso = true;
  pausarEscanerPOS();
  mostrarLoaderCatalogoGlobalPOS(true);

  let resultadoGlobal = { encontrado: false, errorRed: false, nombre: '', imagenUrl: '' };
  try {
    resultadoGlobal = await buscarEnCatalogoGlobalPOS(codigoLimpio);
  } finally {
    mostrarLoaderCatalogoGlobalPOS(false);
  }

  const aceptaRegistrar = await confirmarRegistroGlobalPOS({
    codigo: codigoLimpio,
    encontrado: resultadoGlobal.encontrado,
    nombre: resultadoGlobal.nombre || '',
    imagenUrl: resultadoGlobal.imagenUrl || ''
  });

  posLookupEnCurso = false;

  if (!aceptaRegistrar) {
    await reanudarEscanerPOS();
    return;
  }

  abrirModalProductoDesdePOS({
    codigo_qr: codigoLimpio,
    nombre: resultadoGlobal.encontrado ? resultadoGlobal.nombre : '',
    imagen_url: resultadoGlobal.encontrado ? resultadoGlobal.imagenUrl : ''
  });
}

async function onPosScanSuccess(decodedText) {
  if (posLookupEnCurso || camaraPausadaPorModal || modalProductoDesdePOS) return;
  const codigo = String(decodedText || '').trim();
  if (!codigo) return;

  // Anti-rebote: cooldown de 1.8 segundos por código escaneado
  const ahora = Date.now();
  const ultimoEscaneo = posScanCooldowns.get(codigo) || 0;
  if (ahora - ultimoEscaneo < POS_SCAN_COOLDOWN_MS) return;
  posScanCooldowns.set(codigo, ahora);

  await buscarYAgregarPorCodigoQR(codigo);
}

async function buscarYAgregarPorCodigoQR(codigoEscaneado) {
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;
  const codigoLimpio = String(codigoEscaneado || '').trim();
  if (!codigoLimpio) return;

  const { data: producto, error } = await supabaseClient
    .from('productos')
    .select('*')
    .eq('codigo_qr', codigoLimpio)
    .eq('negocio_id', negocioId)
    .eq('activo', true)
    .maybeSingle();

  if (getNegocioActivoId() !== negocioId) return;

  if (error) {
    console.error('Error buscando producto QR:', error);
    toast('Error al consultar producto en Supabase', 'danger');
    return;
  }

  if (!producto || String(producto.negocio_id || '') !== negocioId) {
    await manejarCodigoNoEncontradoEnPOS(codigoLimpio);
    return;
  }

  agregarProductoAlCarritoPOS(producto, true);
}

async function manejarIngresoManualPOS(e) {
  e.preventDefault();
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return toast('No hay negocio activo', 'danger');

  const inputEl = $('#posManualInput');
  const termino = inputEl ? inputEl.value.trim() : '';
  if (!termino) return;

  try {
    // 1. Buscar primero por coincidencia exacta de codigo_qr en este negocio
    const { data: porQr, error: qrErr } = await supabaseClient
      .from('productos')
      .select('*')
      .eq('codigo_qr', termino)
      .eq('negocio_id', negocioId)
      .eq('activo', true)
      .maybeSingle();

    if (qrErr) throw qrErr;
    if (getNegocioActivoId() !== negocioId) return;

    let productoSeleccionado = (porQr && String(porQr.negocio_id || '') === negocioId) ? porQr : null;

    // 2. Si no coincide por codigo_qr, buscar por nombre en este negocio
    if (!productoSeleccionado) {
      const patron = termino.replace(/[\\%_]/g, '\\$&');
      const { data: porNombre, error: nomErr } = await supabaseClient
        .from('productos')
        .select('*')
        .eq('negocio_id', negocioId)
        .eq('activo', true)
        .ilike('nombre', `%${patron}%`)
        .order('nombre')
        .limit(10);

      if (nomErr) throw nomErr;
      if (getNegocioActivoId() !== negocioId) return;

      const filtrados = (porNombre || []).filter(p => String(p.negocio_id || '') === negocioId);
      if (filtrados.length > 0) {
        const exacto = filtrados.find(p => p.nombre.trim().toLowerCase() === termino.toLowerCase());
        if (exacto) {
          productoSeleccionado = exacto;
        } else if (filtrados.length === 1) {
          productoSeleccionado = filtrados[0];
        } else {
          toast(`Varios productos coinciden con "${termino}". Selecciona uno exacto o usa su QR.`, 'warning');
          return;
        }
      }
    }

    if (!productoSeleccionado) {
      await manejarCodigoNoEncontradoEnPOS(termino);
      return;
    }

    const agregado = agregarProductoAlCarritoPOS(productoSeleccionado, true);
    if (agregado && inputEl) {
      inputEl.value = '';
      inputEl.focus();
    }
  } catch (err) {
    console.error('Error en búsqueda manual POS:', err);
    toast('Error al buscar producto', 'danger');
  }
}

function obtenerStockDisponiblePOS(producto) {
  const enLista = allProducts.find(p => String(p.id) === String(producto.id));
  return Number((enLista ? enLista.stock : producto.stock) ?? 0);
}

function agregarProductoAlCarritoPOS(producto, conBeep = true) {
  const stockDisponible = Number(producto.stock ?? 0);
  const existente = posCart.find(i => String(i.id) === String(producto.id));
  const cantidadEnCarrito = existente ? existente.cantidad : 0;

  if ((cantidadEnCarrito + 1) > stockDisponible) {
    toast(`Stock insuficiente para "${producto.nombre}" (Disponible: ${stockDisponible})`, 'warning');
    return false;
  }

  if (existente) {
    existente.cantidad += 1;
    existente.stock = stockDisponible;
    existente.precio = Number(producto.precio);
  } else {
    posCart.push({
      id: producto.id,
      nombre: producto.nombre,
      precio: Number(producto.precio),
      cantidad: 1,
      stock: stockDisponible,
      codigo_qr: producto.codigo_qr || ''
    });
  }

  if (conBeep) reproducirBeepPOS();
  renderPosCart();
  toast(`+1 ${producto.nombre}`, 'success');
  return true;
}

function cambiarCantidadPOS(id, delta) {
  const idx = posCart.findIndex(i => String(i.id) === String(id));
  if (idx === -1) return;

  const item = posCart[idx];
  const nuevaCantidad = item.cantidad + delta;

  if (nuevaCantidad <= 0) {
    posCart.splice(idx, 1);
    renderPosCart();
    return;
  }

  const stockDisponible = obtenerStockDisponiblePOS(item);
  if (nuevaCantidad > stockDisponible) {
    toast(`Stock insuficiente para "${item.nombre}" (Disponible: ${stockDisponible})`, 'warning');
    return;
  }

  item.cantidad = nuevaCantidad;
  item.stock = stockDisponible;
  renderPosCart();
}

function eliminarItemPOS(id) {
  posCart = posCart.filter(i => String(i.id) !== String(id));
  renderPosCart();
}

function renderPosCart() {
  const tbody = $('#posCartBody');
  const totalEl = $('#posTotal');
  const btnCheckout = $('#btnPosCheckout');
  if (!tbody || !totalEl || !btnCheckout) return;

  if (!posCart.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-5">Escanea un producto o agrégalo manualmente para iniciar la venta.</td></tr>';
    totalEl.textContent = fmt(0);
    btnCheckout.disabled = true;
    return;
  }

  const total = posCart.reduce((sum, i) => sum + (Number(i.precio) * Number(i.cantidad)), 0);

  tbody.innerHTML = posCart.map(item => `
    <tr>
      <td>
        <div class="fw-bold">${esc(item.nombre)}</div>
        <small class="text-muted">Stock disp.: ${esc(obtenerStockDisponiblePOS(item))}${item.codigo_qr ? ` · QR: ${esc(item.codigo_qr)}` : ''}</small>
      </td>
      <td>${fmt(item.precio)}</td>
      <td class="text-center">
        <div class="btn-group btn-group-sm" role="group">
          <button type="button" class="btn btn-outline-secondary pos-qty-btn" data-id="${esc(item.id)}" data-delta="-1">−</button>
          <span class="btn btn-light disabled fw-bold text-dark px-3">${esc(item.cantidad)}</span>
          <button type="button" class="btn btn-outline-secondary pos-qty-btn" data-id="${esc(item.id)}" data-delta="1">+</button>
        </div>
      </td>
      <td class="text-end fw-bold">${fmt(Number(item.precio) * Number(item.cantidad))}</td>
      <td class="text-center">
        <button type="button" class="btn btn-sm btn-outline-danger pos-del-btn" data-id="${esc(item.id)}" title="Eliminar">
          <i class="bi bi-trash"></i>
        </button>
      </td>
    </tr>
  `).join('');

  totalEl.textContent = fmt(total);
  btnCheckout.disabled = false;

  $$('#posCartBody .pos-qty-btn').forEach(b => {
    b.addEventListener('click', () => cambiarCantidadPOS(b.dataset.id, parseInt(b.dataset.delta, 10)));
  });
  $$('#posCartBody .pos-del-btn').forEach(b => {
    b.addEventListener('click', () => eliminarItemPOS(b.dataset.id));
  });
}

function generarIdempotencyKeyAdmin() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
    window.crypto.getRandomValues(b);
  } else {
    for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  }
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function ejecutarVentaPresencialAtomica({ negocioId, metodoPago, items, clienteNombre, esExpress = false, idempotencyKey }) {
  if (!obtenerCapacidadesPlanActivo().posFisico) {
    throw new Error('POS Físico y Venta Rápida requieren Plan Pro o Enterprise.');
  }
  const { data, error } = await supabaseClient.rpc('registrar_venta_pos_atomica', {
    p_negocio_id: negocioId,
    p_metodo_pago: metodoPago,
    p_items: items,
    p_cliente_nombre: clienteNombre,
    p_es_express: Boolean(esExpress),
    p_idempotency_key: idempotencyKey || generarIdempotencyKeyAdmin()
  });

  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new Error('Falta ejecutar la migración sql/20_pos_atomico_y_lotes_fefo.sql en Supabase.');
    }
    throw new Error(error.message || 'No se pudo registrar la venta presencial.');
  }

  if (!data || !data.id) {
    throw new Error('No se recibió confirmación del servidor al registrar la venta.');
  }

  return data;
}

async function procesarVentaPOS() {
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return toast('No hay negocio activo', 'danger');
  if (!posCart.length) return toast('El carrito POS está vacío', 'warning');

  const btn = $('#btnPosCheckout');
  const origHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Registrando venta...';

  const idempotencyKey = generarIdempotencyKeyAdmin();

  try {
    const metodoPago = $('#posMetodoPago') ? $('#posMetodoPago').value : 'Efectivo';
    const itemsPayload = posCart.map(i => ({
      producto_id: String(i.id),
      cantidad: Number(i.cantidad)
    }));

    const resultado = await ejecutarVentaPresencialAtomica({
      negocioId,
      metodoPago,
      items: itemsPayload,
      clienteNombre: 'Cliente POS',
      esExpress: false,
      idempotencyKey
    });

    if (getNegocioActivoId() !== negocioId) return;

    posCart = [];
    renderPosCart();
    toast(`Venta POS #${resultado.numero_pedido || ''} registrada (${fmt(resultado.total)}) ✅`, 'success');
    await Promise.all([loadProducts(), loadOrders(), cargarAlertasVencimiento()]);
  } catch (err) {
    console.error('Error procesando venta POS:', err);
    toast(err?.message || 'Error al registrar la venta POS', 'danger');
    await loadProducts().catch(() => {});
  } finally {
    btn.innerHTML = origHtml;
    btn.disabled = posCart.length === 0;
  }
}

if ($('#posManualForm')) {
  $('#posManualForm').addEventListener('submit', manejarIngresoManualPOS);
}
if ($('#btnPosClearCart')) {
  $('#btnPosClearCart').addEventListener('click', () => {
    if (!posCart.length) return;
    posCart = [];
    renderPosCart();
    toast('Carrito POS vaciado', 'warning');
  });
}
if ($('#btnPosCheckout')) {
  $('#btnPosCheckout').addEventListener('click', procesarVentaPOS);
}
if ($('#btnPosRestartCamera')) {
  $('#btnPosRestartCamera').addEventListener('click', async () => {
    await detenerEscanerPOS();
    await iniciarEscanerPOS();
  });
}
if ($('#productModal')) {
  $('#productModal').addEventListener('shown.bs.modal', () => {
    if (pendingPosModalFocusId) {
      const targetInput = $(pendingPosModalFocusId);
      pendingPosModalFocusId = null;
      if (targetInput) {
        targetInput.focus();
        if (typeof targetInput.select === 'function') targetInput.select();
      }
    }
  });
  $('#productModal').addEventListener('hidden.bs.modal', async () => {
    modalProductoDesdePOS = false;
    pendingPosModalFocusId = null;
    productoImagenSeq++;
    procesandoImagenProducto = false;
    productoImagenPromise = null;
    limpiarProductoImagenProcesadaPendiente();
    actualizarBadgePesoImagenProducto('');
    if (camaraPausadaPorModal) {
      await reanudarEscanerPOS();
    }
  });
}
renderPosCart();

// =============================================================================
// MÓDULO ERP: CONTROL DE LOTES, COSTOS Y ALERTAS DE VENCIMIENTO (FEFO / FIFO)
// =============================================================================
function parseFechaLocal(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function calcularDiasHastaVencimiento(dateStr) {
  const fechaVenc = parseFechaLocal(dateStr);
  if (!fechaVenc) return null;
  const hoy = new Date();
  const hoyLocal = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.round((fechaVenc.getTime() - hoyLocal.getTime()) / 86400000);
}

function fmtFechaCorta(dateStr) {
  const d = parseFechaLocal(dateStr);
  if (!d) return '—';
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function obtenerEstadoBadgeLote(lote) {
  if (Number(lote.cantidad_actual) <= 0) {
    return '<span class="badge bg-secondary">Agotado</span>';
  }
  if (!lote.fecha_vencimiento) {
    return '<span class="badge bg-success">Vigente</span>';
  }
  const dias = calcularDiasHastaVencimiento(lote.fecha_vencimiento);
  if (dias === null) return '<span class="badge bg-success">Vigente</span>';
  if (dias < 0) {
    return `<span class="badge bg-danger">Vencido (${Math.abs(dias)}d)</span>`;
  }
  if (dias <= 30) {
    return `<span class="badge bg-warning text-dark">Por vencer (${dias === 0 ? 'hoy' : `${dias}d`})</span>`;
  }
  return '<span class="badge bg-success">Vigente</span>';
}

window.abrirModalLotes = async (productoId) => {
  if (!obtenerCapacidadesPlanActivo().lotesFefo) {
    return toast('La gestión de Lotes FEFO requiere Plan Pro o Enterprise.', 'warning');
  }
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return toast('No hay negocio activo', 'danger');
  const prod = allProducts.find(p => String(p.id) === String(productoId) && String(p.negocio_id || '') === negocioId);
  if (!prod) return toast('Producto no encontrado', 'warning');

  if ($('#loteProductoId')) $('#loteProductoId').value = prod.id;
  if ($('#lotesProductoNombre')) $('#lotesProductoNombre').textContent = prod.nombre;
  if ($('#lotesStockTotal')) $('#lotesStockTotal').textContent = `Stock total: ${Number(prod.stock ?? 0)} u.`;

  if ($('#formNuevoLote')) $('#formNuevoLote').reset();
  if ($('#loteProductoId')) $('#loteProductoId').value = prod.id;
  if ($('#loteCostoUnitario')) $('#loteCostoUnitario').value = '0.00';

  const modalEl = $('#modalLotesProducto');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  await cargarLotesProducto(prod.id);
};

async function cargarLotesProducto(productoId) {
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;
  const tbody = $('#tablaLotesBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Cargando lotes...</td></tr>';
  }

  const { data: lotes, error } = await supabaseClient
    .from('lotes')
    .select('*')
    .eq('negocio_id', negocioId)
    .eq('producto_id', productoId)
    .order('fecha_vencimiento', { ascending: true, nullsFirst: false })
    .order('fecha_ingreso', { ascending: true });

  if (getNegocioActivoId() !== negocioId) return;

  if (error) {
    console.error('Error cargando lotes:', error);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-danger py-3">Error al cargar lotes.</td></tr>';
    }
    return;
  }

  const lista = (lotes || []).filter(l => String(l.negocio_id || '') === negocioId);
  const totalCalculado = lista.reduce((acc, l) => acc + Number(l.cantidad_actual || 0), 0);
  if ($('#lotesStockTotal')) {
    $('#lotesStockTotal').textContent = `Stock total: ${totalCalculado} u.`;
  }

  renderTablaLotes(lista);
}

function renderTablaLotes(lotes) {
  const tbody = $('#tablaLotesBody');
  if (!tbody) return;

  if (!lotes.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-4">Este producto aún no tiene lotes registrados.</td></tr>';
    return;
  }

  tbody.innerHTML = lotes.map(l => `
    <tr>
      <td>
        <div class="fw-bold">${l.codigo_lote ? esc(l.codigo_lote) : '<span class="text-muted fst-italic">Sin código</span>'}</div>
        <small class="text-muted">Ing.: ${fmtDate(l.fecha_ingreso)}</small>
      </td>
      <td><strong>${esc(l.cantidad_actual)}</strong> / ${esc(l.cantidad_inicial)} u.</td>
      <td>${fmt(l.costo_unitario)}</td>
      <td>${l.fecha_vencimiento ? esc(fmtFechaCorta(l.fecha_vencimiento)) : '<span class="text-muted">No vence</span>'}</td>
      <td>${obtenerEstadoBadgeLote(l)}</td>
      <td class="text-center">
        <div class="d-inline-flex gap-1">
          ${Number(l.cantidad_actual) > 0 ? `<button type="button" class="btn btn-sm btn-outline-warning btn-merma-lote" data-lote-id="${esc(l.id)}" data-prod-id="${esc(l.producto_id)}" title="Dar de baja saldo (Merma)"><i class="bi bi-box-arrow-down"></i></button>` : ''}
          <button type="button" class="btn btn-sm btn-outline-danger btn-del-lote" data-lote-id="${esc(l.id)}" data-prod-id="${esc(l.producto_id)}" title="Eliminar lote">
            <i class="bi bi-trash"></i>
          </button>
        </div>
      </td>
    </tr>
  `).join('');

  $$('#tablaLotesBody .btn-merma-lote').forEach(btn => {
    btn.addEventListener('click', () => darBajaMermaLote(btn.dataset.loteId, btn.dataset.prodId));
  });
  $$('#tablaLotesBody .btn-del-lote').forEach(btn => {
    btn.addEventListener('click', () => eliminarLoteProducto(btn.dataset.loteId, btn.dataset.prodId));
  });
}

async function darBajaMermaLote(loteId, productoId) {
  if (!confirm('¿Dar de baja todo el saldo restante de este lote como merma/vencido? Quedará registrado en historial con saldo 0.')) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;

  const { data, error } = await supabaseClient.rpc('dar_baja_lote_merma', {
    p_lote_id: loteId,
    p_negocio_id: negocioId
  });

  if (error) {
    console.error('Error registrando merma:', error);
    return toast('No se pudo dar de baja el lote: ' + (error.message || ''), 'danger');
  }

  toast(`Merma registrada (${Number(data?.cantidad_baja || 0)} u. dadas de baja) ✅`);
  await Promise.all([cargarLotesProducto(productoId), loadProducts(), cargarAlertasVencimiento()]);
}

async function eliminarLoteProducto(loteId, productoId) {
  if (!confirm('¿Eliminar este lote del historial? El stock total del producto se recalculará automáticamente.')) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;

  const { data: delRows, error } = await supabaseClient
    .from('lotes')
    .delete()
    .eq('id', loteId)
    .eq('negocio_id', negocioId)
    .eq('producto_id', productoId)
    .select('id');

  if (error) {
    console.error('Error eliminando lote:', error);
    return toast('No se pudo eliminar el lote: ' + (error.message || ''), 'danger');
  }
  if (!delRows || delRows.length === 0) {
    return toast('No se encontró el lote en este negocio.', 'warning');
  }

  toast('Lote eliminado y stock recalculado ✅');
  await Promise.all([cargarLotesProducto(productoId), loadProducts(), cargarAlertasVencimiento()]);
}

if ($('#formNuevoLote')) {
  $('#formNuevoLote').addEventListener('submit', async (e) => {
    e.preventDefault();
    const negocioId = getNegocioActivoId();
    if (!negocioId || !supabaseClient) return toast('No hay negocio activo', 'danger');

    const productoId = $('#loteProductoId') ? $('#loteProductoId').value : '';
    const cantidad = parseInt($('#loteCantidad') ? $('#loteCantidad').value : '0', 10);
    const costoUnitario = parseFloat($('#loteCostoUnitario') ? $('#loteCostoUnitario').value : '0');
    const codigoLote = $('#loteCodigo') ? $('#loteCodigo').value.trim() : '';
    const fechaVenc = $('#loteFechaVencimiento') ? $('#loteFechaVencimiento').value.trim() : '';

    if (!productoId) return toast('Producto inválido', 'danger');
    if (isNaN(cantidad) || cantidad <= 0) return toast('La cantidad ingresada debe ser mayor a 0', 'warning');
    if (isNaN(costoUnitario) || costoUnitario < 0) return toast('El costo unitario no puede ser negativo', 'warning');

    const prod = allProducts.find(p => String(p.id) === String(productoId) && String(p.negocio_id || '') === negocioId);
    if (!prod) return toast('El producto no pertenece al negocio activo', 'danger');

    const btn = $('#btnGuardarLote');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = 'Guardando...';
    }

    try {
      const payload = {
        negocio_id: negocioId,
        producto_id: productoId,
        codigo_lote: codigoLote || null,
        cantidad_inicial: cantidad,
        cantidad_actual: cantidad,
        costo_unitario: Number(costoUnitario.toFixed(2)),
        precio_venta: Number(prod.precio),
        fecha_vencimiento: fechaVenc || null
      };

      const { error } = await supabaseClient.from('lotes').insert(payload);
      if (error) throw error;

      if ($('#formNuevoLote')) $('#formNuevoLote').reset();
      if ($('#loteProductoId')) $('#loteProductoId').value = productoId;
      if ($('#loteCostoUnitario')) $('#loteCostoUnitario').value = '0.00';

      toast(`Lote registrado (+${cantidad} u.) ✅`);
      await Promise.all([cargarLotesProducto(productoId), loadProducts(), cargarAlertasVencimiento()]);
    } catch (err) {
      console.error('Error guardando lote:', err);
      toast('Error al guardar lote: ' + (err?.message || 'Desconocido'), 'danger');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  });
}

async function cargarAlertasVencimiento() {
  if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;
  const listEl = $('#alertasVencimientoList');
  const badgeEl = $('#alertasVencimientoBadge');
  if (!listEl) return;

  const hoy = new Date();
  const limite = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + 30);
  const limiteIso = `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, '0')}-${String(limite.getDate()).padStart(2, '0')}`;

  const { data, error } = await supabaseClient
    .from('lotes')
    .select('id, negocio_id, producto_id, codigo_lote, cantidad_actual, fecha_vencimiento, productos(nombre, codigo_qr)')
    .eq('negocio_id', negocioId)
    .gt('cantidad_actual', 0)
    .not('fecha_vencimiento', 'is', null)
    .lte('fecha_vencimiento', limiteIso)
    .order('fecha_vencimiento', { ascending: true });

  if (getNegocioActivoId() !== negocioId) return;

  if (error) {
    console.error('Error cargando alertas de vencimiento:', error);
    if (badgeEl) {
      badgeEl.className = 'badge bg-secondary rounded-pill px-3 py-2';
      badgeEl.textContent = 'Sin datos';
    }
    listEl.innerHTML = '<div class="text-muted small">No se pudieron consultar las alertas de vencimiento.</div>';
    return;
  }

  const filtrados = (data || []).filter(l => String(l.negocio_id || '') === negocioId);
  renderAlertasVencimiento(filtrados);
}

function renderAlertasVencimiento(lotesAlerta) {
  const listEl = $('#alertasVencimientoList');
  const badgeEl = $('#alertasVencimientoBadge');
  if (!listEl) return;

  if (!lotesAlerta || !lotesAlerta.length) {
    if (badgeEl) {
      badgeEl.className = 'badge bg-success rounded-pill px-3 py-2';
      badgeEl.textContent = '0 alertas';
    }
    listEl.innerHTML = `
      <div class="alert alert-success d-flex align-items-center gap-2 mb-0 py-2 small">
        <i class="bi bi-check-circle-fill"></i>
        <span>Inventario sin vencimientos próximos</span>
      </div>
    `;
    return;
  }

  const vencidosCount = lotesAlerta.filter(l => {
    const dias = calcularDiasHastaVencimiento(l.fecha_vencimiento);
    return dias !== null && dias < 0;
  }).length;

  if (badgeEl) {
    badgeEl.className = vencidosCount > 0
      ? 'badge bg-danger rounded-pill px-3 py-2'
      : 'badge bg-warning text-dark rounded-pill px-3 py-2';
    badgeEl.textContent = `${lotesAlerta.length} ${lotesAlerta.length === 1 ? 'lote' : 'lotes'} en alerta`;
  }

  listEl.innerHTML = `
    <div class="list-group list-group-flush">
      ${lotesAlerta.map(l => {
        const dias = calcularDiasHastaVencimiento(l.fecha_vencimiento);
        const esVencido = dias !== null && dias < 0;
        const nombreProd = l.productos ? l.productos.nombre : 'Producto';
        const qrProd = l.productos && l.productos.codigo_qr ? ` · QR: ${esc(l.productos.codigo_qr)}` : '';
        const estadoBadge = esVencido
          ? `<span class="badge bg-danger">Vencido hace ${Math.abs(dias)}d</span>`
          : `<span class="badge bg-warning text-dark">${dias === 0 ? 'Vence hoy' : `Vence en ${dias}d`}</span>`;
        const rowClass = esVencido ? 'border-start border-4 border-danger bg-danger-subtle' : 'border-start border-4 border-warning';

        return `
          <div class="list-group-item d-flex justify-content-between align-items-center flex-wrap gap-2 px-3 py-2 ${rowClass}">
            <div>
              <div class="d-flex align-items-center flex-wrap gap-2">
                ${estadoBadge}
                <strong>${esc(nombreProd)}</strong>
                <span class="badge bg-dark">${esc(l.cantidad_actual)} u. en riesgo</span>
              </div>
              <small class="text-muted">
                ${l.codigo_lote ? `Lote: ${esc(l.codigo_lote)}` : 'Lote sin código'} · Vence: ${esc(fmtFechaCorta(l.fecha_vencimiento))}${qrProd}
              </small>
            </div>
            <button type="button" class="btn btn-sm btn-outline-dark rounded-pill px-3 btn-alerta-lote" data-prod-id="${esc(l.producto_id)}">
              <i class="bi bi-boxes me-1"></i>Ver lotes
            </button>
          </div>
        `;
      }).join('')}
    </div>
  `;

  $$('#alertasVencimientoList .btn-alerta-lote').forEach(btn => {
    btn.addEventListener('click', () => abrirModalLotes(btn.dataset.prodId));
  });
}

// =============================================================================
// MÓDULO ADICIONAL: VENTA RÁPIDA (EXPRESS) CON PRECIOS EDITABLES Y FEFO
// =============================================================================
const roundCentsExpress = (n) => Math.max(0, Math.round(Number(n || 0) * 100));
const roundMoneyExpress = (n) => roundCentsExpress(n) / 100;

function calcularTotalExpressCents() {
  return carritoExpress.reduce((sum, item) => sum + roundCentsExpress(item.subtotal), 0);
}

async function cargarProductosExpress() {
  if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
  if (!supabaseClient) return;
  let tenantId;
  try {
    tenantId = getTenantIdOrThrow();
  } catch (_) {
    productosExpressCache = [];
    renderGridProductosExpress();
    renderCarritoExpress();
    return;
  }

  const gridEl = $('#gridProductosExpress');
  if (gridEl && !productosExpressCache.length) {
    gridEl.innerHTML = '<div class="col-12 text-center text-muted py-4">Cargando productos...</div>';
  }

  const { data, error } = await supabaseClient
    .from('productos')
    .select('id, negocio_id, nombre, precio, stock, categoria, activo, imagen_url')
    .eq('negocio_id', tenantId)
    .order('nombre', { ascending: true });

  if (getNegocioActivoId() !== tenantId) return;

  if (error) {
    console.error('Error cargando productos Express:', error);
    if (gridEl) {
      gridEl.innerHTML = '<div class="col-12 text-center text-danger py-4">No se pudieron cargar los productos.</div>';
    }
    toast('Error al cargar productos de Venta Rápida', 'danger');
    return;
  }

  productosExpressCache = (data || []).filter(p => String(p.negocio_id || '') === tenantId && p.activo !== false);

  // Sincronizar límites de stock si el carrito ya tenía ítems previos
  const mapaActual = new Map(productosExpressCache.map(p => [String(p.id), p]));
  carritoExpress = carritoExpress
    .map(item => {
      const prod = mapaActual.get(String(item.id));
      if (!prod || Number(prod.stock || 0) <= 0) return null;
      const stockReal = Number(prod.stock || 0);
      const nuevaCant = Math.min(item.cantidad, stockReal);
      if (nuevaCant !== item.cantidad) {
        const nuevoSub = roundMoneyExpress(item.precioUnitario * nuevaCant);
        return { ...item, cantidad: nuevaCant, stock: stockReal, subtotal: nuevoSub };
      }
      return { ...item, stock: stockReal };
    })
    .filter(Boolean);

  renderGridProductosExpress();
  renderCarritoExpress();
}

function renderGridProductosExpress() {
  const gridEl = $('#gridProductosExpress');
  if (!gridEl) return;

  const q = String($('#buscadorExpress')?.value || '').trim().toLowerCase();
  const filtrados = q
    ? productosExpressCache.filter(p =>
        String(p.nombre || '').toLowerCase().includes(q) ||
        String(p.categoria || '').toLowerCase().includes(q)
      )
    : productosExpressCache;

  if (!filtrados.length) {
    gridEl.innerHTML = `
      <div class="col-12">
        <div class="alert alert-light border text-center text-muted py-4 mb-0">
          ${q ? 'No hay productos que coincidan con tu búsqueda.' : 'No hay productos registrados en este negocio.'}
        </div>
      </div>
    `;
    return;
  }

  const mapaCarrito = new Map(carritoExpress.map(i => [String(i.id), Number(i.cantidad || 0)]));
  const colorKit = obtenerColorPlaceholderProductoAdmin();

  gridEl.innerHTML = filtrados.map(prod => {
    const idStr = String(prod.id);
    const enCarrito = mapaCarrito.get(idStr) || 0;
    const stockReal = Number(prod.stock ?? 0);
    const disponible = Math.max(0, stockReal - enCarrito);
    const sinStock = disponible <= 0;
    const badgeClass = sinStock
      ? 'badge bg-secondary'
      : 'badge bg-success-subtle text-success border border-success-subtle';
    const badgeTexto = sinStock ? 'Agotado' : `Stock: ${disponible}`;
    const btnClasses = sinStock
      ? 'btn btn-light border w-100 h-100 text-start btn-producto-express opacity-50'
      : 'btn btn-light border shadow-sm w-100 h-100 text-start btn-producto-express';

    return `
      <div class="col">
        <button
          type="button"
          class="${btnClasses}"
          data-id="${esc(idStr)}"
          title="${esc(prod.nombre)}"
          ${sinStock ? 'disabled' : ''}
        >
          <div class="express-prod-thumb-wrap" data-express-prod-thumb="${esc(idStr)}">
            <div class="express-prod-placeholder" style="background-color: ${esc(colorKit)};">${ADMIN_PROD_PLACEHOLDER_SVG}</div>
          </div>
          <div class="express-prod-info">
            <div class="express-prod-nombre fw-bold text-dark">${esc(prod.nombre)}</div>
            <div class="express-prod-meta">
              <span class="express-prod-precio fw-bold text-success">${fmt(prod.precio)}</span>
              <span class="${badgeClass} express-prod-stock">${esc(badgeTexto)}</span>
            </div>
          </div>
        </button>
      </div>
    `;
  }).join('');

  hidratarMiniaturasProductosAdmin({
    selector: '#gridProductosExpress [data-express-prod-thumb]',
    idAttr: 'data-express-prod-thumb',
    productos: filtrados,
    placeholderSelector: '.express-prod-placeholder',
    imgClassName: 'express-prod-thumb',
    lazy: true
  });

  $$('#gridProductosExpress .btn-producto-express').forEach(btn => {
    btn.addEventListener('click', () => agregarProductoExpress(btn.dataset.id));
  });
}

function agregarProductoExpress(prodId) {
  if (procesandoVentaExpress) return;
  const prod = productosExpressCache.find(p => String(p.id) === String(prodId));
  if (!prod) return;

  const stockReal = Number(prod.stock ?? 0);
  const existente = carritoExpress.find(i => String(i.id) === String(prod.id));
  const nuevaCant = (existente ? existente.cantidad : 0) + 1;

  if (nuevaCant > stockReal) {
    toast(`⚠️ Stock insuficiente para "${prod.nombre}" (disponible: ${stockReal}).`, 'warning');
    return;
  }

  navigator.vibrate?.(30);

  if (existente) {
    existente.cantidad = nuevaCant;
    existente.stock = stockReal;
    existente.subtotal = roundMoneyExpress(existente.precioUnitario * existente.cantidad);
  } else {
    const precioBase = roundMoneyExpress(prod.precio);
    carritoExpress.push({
      id: String(prod.id),
      nombre: prod.nombre,
      precioOriginal: precioBase,
      precioUnitario: precioBase,
      subtotal: precioBase,
      cantidad: 1,
      stock: stockReal
    });
  }

  renderGridProductosExpress();
  renderCarritoExpress();
}

function cambiarCantidadExpress(prodId, delta) {
  if (procesandoVentaExpress) return;
  const idx = carritoExpress.findIndex(i => String(i.id) === String(prodId));
  if (idx < 0) return;

  const item = carritoExpress[idx];
  const nuevaCant = item.cantidad + delta;

  if (nuevaCant <= 0) {
    carritoExpress.splice(idx, 1);
  } else if (nuevaCant > item.stock) {
    toast(`⚠️ Stock máximo disponible: ${item.stock} u.`, 'warning');
    return;
  } else {
    item.cantidad = nuevaCant;
    item.subtotal = roundMoneyExpress(item.precioUnitario * nuevaCant);
  }

  renderGridProductosExpress();
  renderCarritoExpress();
}

function quitarItemExpress(prodId) {
  if (procesandoVentaExpress) return;
  carritoExpress = carritoExpress.filter(i => String(i.id) !== String(prodId));
  renderGridProductosExpress();
  renderCarritoExpress();
}

function vaciarCarritoExpress() {
  if (procesandoVentaExpress || !carritoExpress.length) return;
  carritoExpress = [];
  renderGridProductosExpress();
  renderCarritoExpress();
}

function findExpressInput(selector, prodId) {
  return $$(selector).find(el => String(el.dataset?.id || '') === String(prodId)) || null;
}

function parseInputNumeroExpress(rawVal) {
  const s = String(rawVal ?? '').trim().replace(',', '.');
  if (s === '') return null;
  const num = Number(s);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function actualizarDisplayTotalExpress() {
  const totalInput = $('#totalExpressInput');
  if (totalInput) {
    totalInput.value = (calcularTotalExpressCents() / 100).toFixed(2);
    totalInput.disabled = carritoExpress.length === 0 || procesandoVentaExpress;
  }
}

function editarPrecioUnitarioExpress(prodId, rawVal) {
  if (procesandoVentaExpress) return;
  const item = carritoExpress.find(i => String(i.id) === String(prodId));
  if (!item) return;

  const unitInput = findExpressInput('#carritoExpressContainer .input-express-precio', prodId);
  const subInput = findExpressInput('#carritoExpressContainer .input-express-subtotal', prodId);
  const num = parseInputNumeroExpress(rawVal);

  if (num === null) {
    if (unitInput) unitInput.value = Number(item.precioUnitario).toFixed(2);
    return;
  }

  item.precioUnitario = num;
  item.subtotal = +(item.cantidad * num).toFixed(2);

  if (unitInput) unitInput.value = item.precioUnitario.toFixed(2);
  if (subInput) subInput.value = item.subtotal.toFixed(2);
  actualizarDisplayTotalExpress();
}

function editarSubtotalLineaExpress(prodId, rawVal) {
  if (procesandoVentaExpress) return;
  const item = carritoExpress.find(i => String(i.id) === String(prodId));
  if (!item) return;

  const unitInput = findExpressInput('#carritoExpressContainer .input-express-precio', prodId);
  const subInput = findExpressInput('#carritoExpressContainer .input-express-subtotal', prodId);
  const num = parseInputNumeroExpress(rawVal);

  if (num === null) {
    if (subInput) subInput.value = Number(item.subtotal).toFixed(2);
    return;
  }

  item.subtotal = roundMoneyExpress(num);
  item.precioUnitario = item.cantidad > 0
    ? +(item.subtotal / item.cantidad).toFixed(4)
    : 0;

  if (unitInput) unitInput.value = item.precioUnitario.toFixed(2);
  if (subInput) subInput.value = item.subtotal.toFixed(2);
  actualizarDisplayTotalExpress();
}

function editarTotalGlobalExpress(rawVal) {
  if (procesandoVentaExpress || !carritoExpress.length) return;
  const num = parseInputNumeroExpress(rawVal);
  if (num === null) {
    actualizarDisplayTotalExpress();
    return;
  }

  const targetCents = roundCentsExpress(num);
  const currentCents = calcularTotalExpressCents();
  const weights = carritoExpress.map(item =>
    currentCents > 0 ? roundCentsExpress(item.subtotal) : Number(item.cantidad || 1)
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  // Prorrateo proporcional a 2 decimales asignando el ajuste residual de céntimos al último ítem
  let restanteCents = targetCents;
  for (let idx = 0; idx < carritoExpress.length - 1; idx++) {
    const prorrateado = totalWeight > 0
      ? Math.round((weights[idx] * targetCents) / totalWeight)
      : 0;
    const asignado = Math.min(restanteCents, Math.max(0, prorrateado));
    carritoExpress[idx].subtotal = asignado / 100;
    carritoExpress[idx].precioUnitario = carritoExpress[idx].cantidad > 0
      ? +(carritoExpress[idx].subtotal / carritoExpress[idx].cantidad).toFixed(4)
      : 0;
    restanteCents -= asignado;
  }

  const ultimo = carritoExpress[carritoExpress.length - 1];
  ultimo.subtotal = restanteCents / 100;
  ultimo.precioUnitario = ultimo.cantidad > 0
    ? +(ultimo.subtotal / ultimo.cantidad).toFixed(4)
    : 0;

  // Actualizar inputs de cada línea sin reconstruir ni destruir los <input>
  $$('#carritoExpressContainer .input-express-precio').forEach(inp => {
    const it = carritoExpress.find(i => String(i.id) === String(inp.dataset.id));
    if (it) inp.value = it.precioUnitario.toFixed(2);
  });
  $$('#carritoExpressContainer .input-express-subtotal').forEach(inp => {
    const it = carritoExpress.find(i => String(i.id) === String(inp.dataset.id));
    if (it) inp.value = it.subtotal.toFixed(2);
  });

  actualizarDisplayTotalExpress();
}

function renderCarritoExpress() {
  const container = $('#carritoExpressContainer');
  const badgeEl = $('#expressItemsBadge');
  const btnEf = $('#btnCobrarExpressEfectivo');
  const btnYp = $('#btnCobrarExpressYape');
  const vaciarBtn = $('#btnVaciarExpress');

  const totalUnidades = carritoExpress.reduce((s, i) => s + Number(i.cantidad || 0), 0);
  if (badgeEl) badgeEl.textContent = `${totalUnidades} u. en carrito`;

  actualizarDisplayTotalExpress();

  const deshabilitar = carritoExpress.length === 0 || procesandoVentaExpress;
  if (btnEf) btnEf.disabled = deshabilitar;
  if (btnYp) btnYp.disabled = deshabilitar;
  if (vaciarBtn) vaciarBtn.disabled = deshabilitar;

  if (!container) return;

  if (!carritoExpress.length) {
    container.innerHTML = `
      <div class="text-center text-muted py-4 border rounded-3 bg-light">
        <i class="bi bi-hand-index-thumb fs-2 d-block mb-1"></i>
        <span class="small">Toca un producto de la lista para iniciar la venta rápida.</span>
      </div>
    `;
    return;
  }

  container.innerHTML = carritoExpress.map(item => `
    <div class="border rounded-3 p-2 mb-2 bg-white">
      <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
        <div>
          <div class="fw-bold text-dark lh-sm">${esc(item.nombre)}</div>
          <small class="text-muted">Catálogo: ${fmt(item.precioOriginal)} · Stock: ${esc(item.stock)}</small>
        </div>
        <button type="button" class="btn btn-sm btn-outline-danger py-0 px-2 btn-express-del" data-id="${esc(item.id)}" title="Quitar ítem">
          <i class="bi bi-x-lg"></i>
        </button>
      </div>

      <div class="row g-2 align-items-center">
        <div class="col-5">
          <label class="form-label small text-muted mb-1">Cantidad</label>
          <div class="btn-group btn-group-sm w-100" role="group">
            <button type="button" class="btn btn-outline-secondary fw-bold btn-express-dec" data-id="${esc(item.id)}">−</button>
            <span class="btn btn-light border disabled fw-bold text-dark opacity-100">${esc(item.cantidad)}</span>
            <button type="button" class="btn btn-outline-secondary fw-bold btn-express-inc" data-id="${esc(item.id)}">+</button>
          </div>
        </div>
        <div class="col-3">
          <label class="form-label small text-muted mb-1">P. Unit.</label>
          <input
            type="number"
            step="0.10"
            min="0"
            inputmode="decimal"
            class="form-control form-control-sm text-end fw-semibold input-express-precio"
            data-id="${esc(item.id)}"
            value="${Number(item.precioUnitario).toFixed(2)}"
          >
        </div>
        <div class="col-4">
          <label class="form-label small text-muted mb-1">Subtotal</label>
          <input
            type="number"
            step="0.10"
            min="0"
            inputmode="decimal"
            class="form-control form-control-sm text-end fw-bold text-success input-express-subtotal"
            data-id="${esc(item.id)}"
            value="${Number(item.subtotal).toFixed(2)}"
          >
        </div>
      </div>
    </div>
  `).join('');

  $$('#carritoExpressContainer .btn-express-dec').forEach(b =>
    b.addEventListener('click', () => cambiarCantidadExpress(b.dataset.id, -1))
  );
  $$('#carritoExpressContainer .btn-express-inc').forEach(b =>
    b.addEventListener('click', () => cambiarCantidadExpress(b.dataset.id, 1))
  );
  $$('#carritoExpressContainer .btn-express-del').forEach(b =>
    b.addEventListener('click', () => quitarItemExpress(b.dataset.id))
  );

  const confirmarAlEnter = (e) => { if (e.key === 'Enter') e.target.blur(); };

  $$('#carritoExpressContainer .input-express-precio').forEach(inp => {
    inp.addEventListener('change', (e) => editarPrecioUnitarioExpress(inp.dataset.id, e.target.value));
    inp.addEventListener('keydown', confirmarAlEnter);
  });
  $$('#carritoExpressContainer .input-express-subtotal').forEach(inp => {
    inp.addEventListener('change', (e) => editarSubtotalLineaExpress(inp.dataset.id, e.target.value));
    inp.addEventListener('keydown', confirmarAlEnter);
  });
}

async function procesarVentaExpress(metodoPago) {
  const activeEl = document.activeElement;
  if (activeEl && activeEl.matches && activeEl.matches('#totalExpressInput, .input-express-precio, .input-express-subtotal')) {
    activeEl.blur();
  }

  if (!carritoExpress.length || procesandoVentaExpress || !supabaseClient) return;

  let tenantId;
  try {
    tenantId = getTenantIdOrThrow();
  } catch (err) {
    return toast(err.message || 'No hay negocio activo', 'danger');
  }

  procesandoVentaExpress = true;
  const btnEf = $('#btnCobrarExpressEfectivo');
  const btnYp = $('#btnCobrarExpressYape');
  const totalInput = $('#totalExpressInput');
  const vaciarBtn = $('#btnVaciarExpress');
  const origEf = btnEf ? btnEf.innerHTML : '';
  const origYp = btnYp ? btnYp.innerHTML : '';

  const btnActivo = metodoPago === 'Yape' ? btnYp : btnEf;
  if (btnEf) btnEf.disabled = true;
  if (btnYp) btnYp.disabled = true;
  if (totalInput) totalInput.disabled = true;
  if (vaciarBtn) vaciarBtn.disabled = true;
  if (btnActivo) {
    btnActivo.innerHTML = '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Registrando...';
  }

  const idempotencyKey = generarIdempotencyKeyAdmin();

  try {
    const metodoNormalizado = metodoPago === 'Yape' ? 'Yape' : 'Efectivo';
    const itemsPayload = carritoExpress.map(i => ({
      producto_id: String(i.id),
      cantidad: Number(i.cantidad),
      subtotal: Number(Number(i.subtotal || 0).toFixed(2))
    }));

    const resultado = await ejecutarVentaPresencialAtomica({
      negocioId: tenantId,
      metodoPago: metodoNormalizado,
      items: itemsPayload,
      clienteNombre: 'Venta Express',
      esExpress: true,
      idempotencyKey
    });

    if (getNegocioActivoId() !== tenantId) return;

    carritoExpress = [];
    if ($('#buscadorExpress')) $('#buscadorExpress').value = '';
    renderCarritoExpress();
    toast(`¡Venta #${resultado.numero_pedido || ''} registrada (${fmt(resultado.total)})!`, 'success');
    await Promise.all([cargarProductosExpress(), loadProducts(), loadOrders(), cargarAlertasVencimiento()]);
  } catch (err) {
    console.error('Error procesando Venta Express:', err);
    toast(err?.message || 'Error al registrar la Venta Express', 'danger');
    await cargarProductosExpress().catch(() => {});
  } finally {
    procesandoVentaExpress = false;
    if (btnEf) btnEf.innerHTML = origEf;
    if (btnYp) btnYp.innerHTML = origYp;
    const vacio = carritoExpress.length === 0;
    if (btnEf) btnEf.disabled = vacio;
    if (btnYp) btnYp.disabled = vacio;
    if (totalInput) totalInput.disabled = vacio;
    if (vaciarBtn) vaciarBtn.disabled = vacio;
  }
}

if ($('#buscadorExpress')) {
  $('#buscadorExpress').addEventListener('input', renderGridProductosExpress);
}
if ($('#btnRecargarExpress')) {
  $('#btnRecargarExpress').addEventListener('click', cargarProductosExpress);
}
if ($('#btnVaciarExpress')) {
  $('#btnVaciarExpress').addEventListener('click', vaciarCarritoExpress);
}
if ($('#carritoExpressContainer')) {
  $('#carritoExpressContainer').addEventListener('focusin', (e) => {
    if (e.target && e.target.matches('.input-express-precio, .input-express-subtotal') && typeof e.target.select === 'function') {
      e.target.select();
    }
  });
}
if ($('#totalExpressInput')) {
  $('#totalExpressInput').addEventListener('focus', (e) => {
    if (typeof e.target.select === 'function') e.target.select();
  });
  $('#totalExpressInput').addEventListener('change', (e) => editarTotalGlobalExpress(e.target.value));
  $('#totalExpressInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
}
if ($('#btnCobrarExpressEfectivo')) {
  $('#btnCobrarExpressEfectivo').addEventListener('click', () => procesarVentaExpress('Efectivo'));
}
if ($('#btnCobrarExpressYape')) {
  $('#btnCobrarExpressYape').addEventListener('click', () => procesarVentaExpress('Yape'));
}

// =============================================================================
// MÓDULO MÓVIL: GASTOS DEL DÍA E INGRESOS EN PISTA (movimientos_caja)
// =============================================================================
const CATEGORIAS_GASTO_DIA = [
  { label: '🥖 Harina / Insumos', value: 'Harina / Insumos' },
  { label: '🛍️ Bolsas / Envases', value: 'Bolsas / Envases' },
  { label: '🚌 Pasajes / Gasolina', value: 'Pasajes / Gasolina' },
  { label: '💡 Luz / Agua / Gas', value: 'Luz / Agua / Gas' },
  { label: '🍽️ Comida / Personal', value: 'Comida / Personal' },
  { label: '📦 Otro gasto', value: 'Otro gasto' }
];

const CATEGORIAS_INGRESO_DIA = [
  { label: '🥖 Venta del día', value: 'Venta del día' },
  { label: '📱 Venta por Yape', value: 'Venta por Yape' },
  { label: '🪙 Sencillo / Caja', value: 'Sencillo / Caja' },
  { label: '🤝 Cobro de deuda', value: 'Cobro de deuda' },
  { label: '✨ Otro ingreso', value: 'Otro ingreso' }
];

function obtenerFechaLimaHoyIso() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (_) {}
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function parseFechaIsoLocal(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

function filtrarMovimientosPorPeriodo(movs, p) {
  const hoyIso = obtenerFechaLimaHoyIso();
  const hoyDate = parseFechaIsoLocal(hoyIso) || new Date();
  if (p === 'hoy') {
    return (movs || []).filter(m => String(m.fecha_movimiento || '').slice(0, 10) === hoyIso);
  }
  let inicio = new Date(hoyDate);
  if (p === 'semana') {
    inicio.setDate(inicio.getDate() - ((inicio.getDay() + 6) % 7));
  } else if (p === 'mes') {
    inicio = new Date(hoyDate.getFullYear(), hoyDate.getMonth(), 1, 0, 0, 0, 0);
  } else {
    return movs || [];
  }
  inicio.setHours(0, 0, 0, 0);
  const fin = new Date(hoyDate);
  fin.setHours(23, 59, 59, 999);
  return (movs || []).filter(m => {
    const dt = parseFechaIsoLocal(m.fecha_movimiento);
    return dt && dt >= inicio && dt <= fin;
  });
}

function calcularResumenFinancieroPeriodo(p) {
  const ordersPeriodo = filterByPeriod(allOrders, p).filter(o => o.estado !== 'cancelado' && o.estado !== 'pendiente');
  let ventasEfectivo = 0;
  let ventasDigital = 0;

  ordersPeriodo.forEach(o => {
    const monto = Number(o.total || 0);
    const met = String(o.metodo_pago || '').toLowerCase();
    if (met.includes('contra entrega') || met.includes('efectivo')) {
      ventasEfectivo += monto;
    } else {
      ventasDigital += monto;
    }
  });
  const ventasTotal = ventasEfectivo + ventasDigital;

  const movsPeriodo = filtrarMovimientosPorPeriodo(allMovimientosCaja, p);
  let ingresosExtraEfectivo = 0;
  let ingresosExtraDigital = 0;
  let egresosEfectivo = 0;
  let egresosDigital = 0;
  let egresosCount = 0;

  movsPeriodo.forEach(m => {
    const monto = Number(m.monto || 0);
    const esEfectivo = String(m.metodo_pago || 'Efectivo') === 'Efectivo';
    if (m.tipo === 'ingreso') {
      if (esEfectivo) ingresosExtraEfectivo += monto;
      else ingresosExtraDigital += monto;
    } else {
      egresosCount++;
      if (esEfectivo) egresosEfectivo += monto;
      else egresosDigital += monto;
    }
  });

  const ingresosExtraTotal = ingresosExtraEfectivo + ingresosExtraDigital;
  const ingresosTotales = ventasTotal + ingresosExtraTotal;
  const egresosTotal = egresosEfectivo + egresosDigital;
  const saldoNeto = ingresosTotales - egresosTotal;
  const efectivoNeto = ventasEfectivo + ingresosExtraEfectivo - egresosEfectivo;
  const digitalNeto = ventasDigital + ingresosExtraDigital - egresosDigital;

  return {
    ventasTotal,
    ingresosExtraTotal,
    ingresosTotales,
    egresosTotal,
    egresosCount,
    saldoNeto,
    efectivoNeto,
    digitalNeto,
    movsPeriodo
  };
}

async function loadMovimientosCaja() {
  if (cuentaSuspendidaAdmin || window.negocioAdminActual?.activo === false) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('movimientos_caja')
    .select('*')
    .eq('negocio_id', negocioId)
    .order('fecha_movimiento', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500);

  if (getNegocioActivoId() !== negocioId) return;
  if (error) {
    console.error('Error cargando movimientos_caja:', error);
    return;
  }

  allMovimientosCaja = (data || []).filter(m => String(m.negocio_id || '') === negocioId);
  renderGastosDia();
  renderCaja();
}

function renderGastosDia() {
  const res = calcularResumenFinancieroPeriodo(currentGastosPeriod);

  if ($('#gastosTotalIngresos')) $('#gastosTotalIngresos').textContent = fmt(res.ingresosTotales);
  if ($('#gastosIngresosDetalle')) {
    $('#gastosIngresosDetalle').textContent = `Web: ${fmt(res.ventasTotal)} · Anotado: ${fmt(res.ingresosExtraTotal)}`;
  }
  if ($('#gastosTotalEgresos')) $('#gastosTotalEgresos').textContent = fmt(res.egresosTotal);
  if ($('#gastosEgresosCount')) {
    $('#gastosEgresosCount').textContent = `${res.egresosCount} gasto${res.egresosCount === 1 ? '' : 's'} anotado${res.egresosCount === 1 ? '' : 's'}`;
  }
  if ($('#gastosSaldoNeto')) $('#gastosSaldoNeto').textContent = fmt(res.saldoNeto);

  const cardNeto = $('#gastosCardNeto');
  if (cardNeto) {
    cardNeto.classList.toggle('kpi-blue', res.saldoNeto >= 0);
    cardNeto.classList.toggle('gastos-kpi-negativo', res.saldoNeto < 0);
  }
  if ($('#gastosNetoSub')) {
    $('#gastosNetoSub').textContent = res.saldoNeto >= 0
      ? 'Todo lo que entró menos tus gastos'
      : 'Gastaste más de lo que entró hoy';
  }
  if ($('#gastosEfectivoMano')) $('#gastosEfectivoMano').textContent = fmt(res.efectivoNeto);
  if ($('#gastosDigitalNeto')) $('#gastosDigitalNeto').textContent = fmt(res.digitalNeto);

  // Actualizar botón de compartir por WhatsApp en lenguaje claro para mamá y papá
  const waBtn = $('#btnCompartirResumenWa');
  if (waBtn) {
    const nombreNeg = String(window.negocioAdminActual?.nombre || 'Mi Negocio').trim();
    const labelPer = currentGastosPeriod === 'hoy' ? 'de Hoy' : (currentGastosPeriod === 'semana' ? 'de la Semana' : 'del Mes');
    const fechaHoy = new Date().toLocaleDateString('es-PE');
    const msgWa =
      `📒 *Cuentas ${labelPer} - ${nombreNeg}* (${fechaHoy})\n` +
      `💵 *Entró:* ${fmt(res.ingresosTotales)}\n` +
      `🛒 *Gasté:* ${fmt(res.egresosTotal)}\n` +
      `✨ *Me queda libre:* ${fmt(res.saldoNeto)}\n` +
      `🪙 En efectivo: ${fmt(res.efectivoNeto)} | 📱 Yape/Banco: ${fmt(res.digitalNeto)}`;
    waBtn.href = `https://wa.me/?text=${encodeURIComponent(msgWa)}`;
  }

  // Breakdown de gastos por categoría
  const catBox = $('#gastosCategoriasBreakdown');
  if (catBox) {
    const porCat = {};
    res.movsPeriodo.filter(m => m.tipo === 'egreso').forEach(m => {
      const cat = String(m.categoria || 'Otros');
      porCat[cat] = (porCat[cat] || 0) + Number(m.monto || 0);
    });
    const ordenadas = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
    if (!ordenadas.length) {
      catBox.innerHTML = '<p class="text-muted small mb-0">Sin gastos registrados en este período.</p>';
    } else {
      catBox.innerHTML = ordenadas.map(([cat, val]) => {
        const pct = res.egresosTotal > 0 ? Math.round((val / res.egresosTotal) * 100) : 0;
        return `
          <div class="mb-2">
            <div class="d-flex justify-content-between small mb-1">
              <span class="fw-semibold text-dark">${esc(cat)}</span>
              <span class="fw-bold text-danger">${fmt(val)} (${pct}%)</span>
            </div>
            <div class="progress" style="height: 7px;">
              <div class="progress-bar bg-danger" role="progressbar" style="width: ${pct}%;"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // Lista móvil de movimientos
  const listEl = $('#listaMovimientosCaja');
  if (!listEl) return;
  const filtrados = res.movsPeriodo.filter(m => {
    if (currentGastosTipoFiltro === 'todos') return true;
    return m.tipo === currentGastosTipoFiltro;
  });

  if (!filtrados.length) {
    listEl.innerHTML = '<div class="text-center text-muted py-4 small">Todavía no anotaste nada aquí. Toca arriba el botón rojo <strong>Anotar un Gasto</strong> o el verde <strong>Anotar Venta / Plata</strong>.</div>';
    return;
  }

  listEl.innerHTML = filtrados.map(m => {
    const esGasto = m.tipo === 'egreso';
    const iconBg = esGasto ? 'bg-danger-subtle text-danger' : 'bg-success-subtle text-success';
    const iconCls = esGasto ? 'bi-cart-dash' : 'bi-cash';
    const montoColor = esGasto ? 'text-danger' : 'text-success';
    const signo = esGasto ? '−' : '+';
    const fechaCorta = m.fecha_movimiento ? String(m.fecha_movimiento).split('-').reverse().slice(0, 2).join('/') : '';
    const descLimpia = String(m.descripcion || '').trim();
    const catLimpia = String(m.categoria || '').trim();
    const tieneDetalleExtra = descLimpia && descLimpia.toLowerCase() !== catLimpia.toLowerCase();
    const tituloItem = tieneDetalleExtra ? descLimpia : (catLimpia || descLimpia);
    return `
      <div class="mov-caja-item d-flex align-items-center justify-content-between gap-2">
        <div class="d-flex align-items-center gap-2 min-w-0">
          <div class="mov-caja-icon ${iconBg}"><i class="bi ${iconCls}"></i></div>
          <div class="min-w-0">
            <div class="fw-bold text-dark text-truncate">${esc(tituloItem)}</div>
            <div class="d-flex flex-wrap align-items-center gap-1 mt-1">
              ${tieneDetalleExtra ? `<span class="badge bg-light text-dark border">${esc(catLimpia)}</span>` : ''}
              <span class="badge bg-secondary-subtle text-dark">${esc(m.metodo_pago)}</span>
              <small class="text-muted ms-1">${esc(fechaCorta)}</small>
            </div>
          </div>
        </div>
        <div class="d-flex align-items-center gap-2 flex-shrink-0">
          <span class="fw-bold fs-6 ${montoColor}">${signo}${fmt(m.monto)}</span>
          <button type="button" class="btn btn-sm btn-outline-danger rounded-pill btn-del-mov" data-mov-id="${esc(m.id)}" title="Borrar">
            <i class="bi bi-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');

  $$('#listaMovimientosCaja .btn-del-mov').forEach(btn => {
    btn.addEventListener('click', () => eliminarMovimientoCaja(btn.dataset.movId));
  });
}

function sincronizarModalMovimientoTipo(tipo) {
  const esGasto = tipo !== 'ingreso';
  if ($('#movTipo')) $('#movTipo').value = esGasto ? 'egreso' : 'ingreso';
  if ($('#modalMovHeader')) {
    $('#modalMovHeader').className = `modal-header text-white ${esGasto ? 'bg-danger' : 'bg-success'}`;
  }
  if ($('#modalMovTitulo')) {
    $('#modalMovTitulo').innerHTML = esGasto
      ? '<i class="bi bi-dash-circle me-2"></i>Anotar un Gasto'
      : '<i class="bi bi-plus-circle me-2"></i>Anotar Venta / Plata';
  }
  if ($('#movCatPreguntaLabel')) {
    $('#movCatPreguntaLabel').textContent = esGasto ? '2. Toca en qué gastaste:' : '2. Toca de qué fue la plata:';
  }
  if ($('#movMetodoPreguntaLabel')) {
    $('#movMetodoPreguntaLabel').textContent = esGasto ? '3. ¿Cómo pagaste?' : '3. ¿Cómo te pagaron?';
  }
  if ($('#movDescLabel')) {
    $('#movDescLabel').textContent = 'Detalle corto (opcional)';
  }
  if ($('#movDescripcion')) {
    $('#movDescripcion').placeholder = esGasto
      ? 'Opcional: ej. 2 sacos de harina (si lo dejas vacío igual guarda)'
      : 'Opcional: ej. Venta de panes de la mañana';
  }

  const gBtn = $('#movTipoGastoBtn');
  const iBtn = $('#movTipoIngresoBtn');
  if (gBtn) gBtn.className = esGasto ? 'btn btn-danger fw-bold py-2 active' : 'btn btn-outline-danger fw-bold py-2';
  if (iBtn) iBtn.className = !esGasto ? 'btn btn-success fw-bold py-2 active' : 'btn btn-outline-success fw-bold py-2';

  const saveBtn = $('#btnGuardarMovimiento');
  if (saveBtn) {
    saveBtn.className = `btn btn-lg fw-bold rounded-pill px-4 ${esGasto ? 'btn-danger' : 'btn-success'}`;
    saveBtn.textContent = esGasto ? 'Guardar Gasto' : 'Guardar Plata';
  }

  const listaCats = esGasto ? CATEGORIAS_GASTO_DIA : CATEGORIAS_INGRESO_DIA;
  const chipsWrap = $('#movCategoriaChips');
  if (chipsWrap) {
    chipsWrap.innerHTML = listaCats.map((c, idx) =>
      `<div class="col-6 d-grid"><button type="button" class="btn btn-sm fw-semibold py-2 ${idx === 0 ? (esGasto ? 'btn-danger text-white' : 'btn-success text-white') : 'btn-outline-secondary'}" data-cat-chip="${esc(c.value)}">${esc(c.label)}</button></div>`
    ).join('');
    chipsWrap.querySelectorAll('[data-cat-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-cat-chip') || '';
        if ($('#movCategoria')) $('#movCategoria').value = val;
        const activeCls = esGasto ? 'btn-danger text-white' : 'btn-success text-white';
        chipsWrap.querySelectorAll('[data-cat-chip]').forEach(b => {
          b.className = `btn btn-sm fw-semibold py-2 ${b === btn ? activeCls : 'btn-outline-secondary'}`;
        });
      });
    });
  }
  if ($('#movCategoria')) $('#movCategoria').value = listaCats[0].value;
}

function abrirModalMovimientoCaja(tipo = 'egreso') {
  if ($('#formMovimientoCaja')) $('#formMovimientoCaja').reset();
  if ($('#movFecha')) $('#movFecha').value = obtenerFechaLimaHoyIso();
  if ($('#movMetodoPago')) $('#movMetodoPago').value = 'Efectivo';
  $$('#movMetodoGroup button[data-metodo]').forEach(b => {
    const activo = b.getAttribute('data-metodo') === 'Efectivo';
    b.className = activo ? 'btn btn-dark btn-sm fw-bold py-2 active' : 'btn btn-outline-secondary btn-sm fw-bold py-2';
  });
  sincronizarModalMovimientoTipo(tipo);
  const modalEl = $('#modalMovimientoCaja');
  if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }
  setTimeout(() => { if ($('#movMonto')) $('#movMonto').focus(); }, 250);
}

async function eliminarMovimientoCaja(movId) {
  if (!confirm('¿Eliminar este movimiento de caja?')) return;
  const negocioId = getNegocioActivoId();
  if (!negocioId || !supabaseClient) return;
  const { error } = await supabaseClient
    .from('movimientos_caja')
    .delete()
    .eq('id', movId)
    .eq('negocio_id', negocioId);
  if (error) {
    toast('No se pudo eliminar: ' + (error.message || ''), 'danger');
    return;
  }
  toast('Movimiento eliminado ✅');
  await loadMovimientosCaja();
}

if ($('#btnNuevoGastoDia')) $('#btnNuevoGastoDia').addEventListener('click', () => abrirModalMovimientoCaja('egreso'));
if ($('#btnNuevoIngresoDia')) $('#btnNuevoIngresoDia').addEventListener('click', () => abrirModalMovimientoCaja('ingreso'));
if ($('#movTipoGastoBtn')) $('#movTipoGastoBtn').addEventListener('click', () => sincronizarModalMovimientoTipo('egreso'));
if ($('#movTipoIngresoBtn')) $('#movTipoIngresoBtn').addEventListener('click', () => sincronizarModalMovimientoTipo('ingreso'));

$$('#movMetodoGroup button[data-metodo]').forEach(btn => {
  btn.addEventListener('click', () => {
    const met = btn.getAttribute('data-metodo') || 'Efectivo';
    if ($('#movMetodoPago')) $('#movMetodoPago').value = met;
    $$('#movMetodoGroup button[data-metodo]').forEach(b => {
      const activo = b === btn;
      b.className = activo ? 'btn btn-dark btn-sm fw-bold py-2 active' : 'btn btn-outline-secondary btn-sm fw-bold py-2';
    });
  });
});

$$('#gastosPeriodFilter button[data-period]').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('#gastosPeriodFilter button[data-period]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentGastosPeriod = btn.dataset.period || 'hoy';
    renderGastosDia();
  });
});

$$('#gastosTipoFiltro button[data-tipo]').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('#gastosTipoFiltro button[data-tipo]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentGastosTipoFiltro = btn.dataset.tipo || 'todos';
    renderGastosDia();
  });
});

$$('#movQuickMontos [data-add-monto]').forEach(btn => {
  btn.addEventListener('click', () => {
    const inp = $('#movMonto');
    if (!inp) return;
    const sum = parseFloat(btn.getAttribute('data-add-monto') || '0');
    const actual = parseFloat(inp.value || '0') || 0;
    inp.value = (actual + sum).toFixed(2);
  });
});
if ($('#btnLimpiarMontoMov')) {
  $('#btnLimpiarMontoMov').addEventListener('click', () => {
    if ($('#movMonto')) { $('#movMonto').value = ''; $('#movMonto').focus(); }
  });
}

if ($('#formMovimientoCaja')) {
  $('#formMovimientoCaja').addEventListener('submit', async (e) => {
    e.preventDefault();
    const negocioId = getNegocioActivoId();
    if (!negocioId || !supabaseClient) return toast('No hay negocio activo', 'danger');

    const tipo = $('#movTipo')?.value === 'ingreso' ? 'ingreso' : 'egreso';
    const monto = Number(parseFloat($('#movMonto')?.value || '0').toFixed(2));
    const categoria = String($('#movCategoria')?.value || '').trim() || (tipo === 'egreso' ? 'Otro gasto' : 'Venta del día');
    const descIngresada = String($('#movDescripcion')?.value || '').trim();
    const descripcion = descIngresada || categoria;
    const metodo_pago = String($('#movMetodoPago')?.value || 'Efectivo').trim();
    const fecha_movimiento = String($('#movFecha')?.value || '').trim() || obtenerFechaLimaHoyIso();

    if (!Number.isFinite(monto) || monto <= 0) return toast('Pon cuánto dinero fue (mayor a S/ 0.00)', 'warning');

    const btn = $('#btnGuardarMovimiento');
    const origTxt = btn ? btn.textContent : 'Guardar';
    if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }

    try {
      const { error } = await supabaseClient.from('movimientos_caja').insert({
        negocio_id: negocioId,
        tipo,
        categoria,
        descripcion,
        monto,
        metodo_pago,
        fecha_movimiento
      });
      if (error) throw error;

      const modalEl = $('#modalMovimientoCaja');
      if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        (bootstrap.Modal.getInstance(modalEl) || bootstrap.Modal.getOrCreateInstance(modalEl)).hide();
      }
      toast(tipo === 'egreso' ? `Gasto anotado (−${fmt(monto)}) ✅` : `Ingreso anotado (+${fmt(monto)}) ✅`, 'success');
      await loadMovimientosCaja();
    } catch (err) {
      toast('Error al guardar movimiento: ' + (err?.message || 'Desconocido'), 'danger');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = origTxt; }
    }
  });
}

// Inicialización de la sesión al cargar el archivo
checkSession();
