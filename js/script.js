// ARCHIVO: js/script.js
// 1. INICIALIZACIÓN SEGURA Y ESTADO MULTI-TENANT
let supabaseClient = null;
try {
  if (window.supabase && window.SUPABASE_URL && window.SUPABASE_ANON_KEY) {
    supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
  }
} catch (e) { console.error("Error al iniciar Supabase:", e); }

// Estado global del inquilino activo y plantilla de giro
window.negocioActual = null;
window.plantillaActual = null;

const FALLBACK_PLANTILLA_GENERAL = {
  clave: 'general',
  badge: 'Tienda Online • Compra Fácil',
  badgeIcon: 'bi-bag-heart-fill',
  titulo: 'Descubre productos elegidos para ti',
  subtitulo: 'Explora nuestro catálogo actualizado, arma tu carrito en segundos y confirma tu pedido.',
  subtituloMarca: '• Tienda Online •',
  cartaSubtitulo: 'Productos seleccionados con entrega rápida',
  cartaTitulo: 'Nuestro Catálogo',
  textoNavCarta: 'Catálogo',
  textoHeroBtn: 'Ver Catálogo',
  icono: 'bi-shop',
  usaHornoSvg: false,
  descripcionFooter: 'Tu tienda de confianza con pedidos simples, rápidos y seguros.',
  heroImagen: 'https://images.unsplash.com/photo-1472851294608-062f824d29cc?auto=format&fit=crop&w=1920&q=80',
  imagenProductoFallback: 'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=600&q=80',
  colores: {
    primario: '#4F46E5',
    secundario: '#312E81',
    acento: '#F97316',
    acentoHover: '#EA580C',
    fondoSuave: '#EEF2FF',
    fondoClaro: '#F8FAFC'
  },
  categoriasDefault: ['Destacados', 'Novedades', 'Ofertas', 'Varios'],
  etiquetasCategoria: {
    Destacados: '⭐ Destacados',
    Novedades: '🆕 Novedades',
    Ofertas: '🔥 Ofertas',
    Varios: '🛍️ Varios'
  }
};

const PLANTILLAS_GIRO = (window.GIROS_CONFIG && window.GIROS_CONFIG.giros)
  ? window.GIROS_CONFIG.giros
  : { general: FALLBACK_PLANTILLA_GENERAL };

const PLANTILLA_GENERAL_BASE = PLANTILLAS_GIRO.general || FALLBACK_PLANTILLA_GENERAL;

const METODOS_PAGO_LABELS = {
  yape: 'Yape',
  plin: 'Plin',
  bcp: 'Transferencia BCP',
  bbva: 'BBVA Continental',
  contraentrega: 'Contra entrega'
};
const METODOS_PAGO_DIGITALES = ['yape', 'plin', 'bcp', 'bbva'];
const TIMEOUT_PAGOS_MS = 10000;

const pagosNegocioCache = new Map();
let pagosNegocioCacheOwnerId = null;
let pagosCargaSeq = 0;
let pagosCargaPromesaActual = null;
let estadoPagosActual = 'idle'; // 'idle' | 'cargando' | 'listo' | 'error'
let datosPagosActual = null;

let cart = [];
let selectedPayment = null;
let comprobanteFile = null;
let comprobanteProcesado = null; // { blob, file, ext, mime, width, height, bytes, originalBytes, previewUrl }
let comprobanteProcesandoPromesa = null;
let comprobanteSeq = 0;
const COMPROBANTE_MAX_WIDTH_PX = 1200;
const COMPROBANTE_MAX_HEIGHT_PX = 1600;
const COMPROBANTE_TARGET_MAX_BYTES = 148 * 1000; // < 150 KB
const COMPROBANTE_MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB
let catalogoProductos = [];
let catalogoCargado = false;
let categoriaActiva = 'Todos';
let textoBusquedaCatalogo = '';

const $ = (sel, ctx = document) => ctx.querySelector(sel);
const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];
const formatPrice = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));
const safeImgUrl = (url, fallback) => {
  const s = String(url || '').trim();
  return /^https?:\/\//i.test(s) ? s : fallback;
};

const HERO_FOCOS_PERMITIDOS = new Set([
  'center',
  'top',
  'bottom',
  'left',
  'right',
  'left top',
  'right top',
  'left bottom',
  'right bottom'
]);

const GIROS_FUENTE_SANS = (window.GIROS_CONFIG && window.GIROS_CONFIG.GIROS_FUENTE_SANS)
  ? window.GIROS_CONFIG.GIROS_FUENTE_SANS
  : new Set(['botica', 'ferreteria', 'libreria', 'minimarket', 'veterinaria', 'taller', 'general']);

function obtenerFuenteGiro(claveGiro) {
  if (window.GIROS_CONFIG && typeof window.GIROS_CONFIG.obtenerFuenteGiro === 'function') {
    return window.GIROS_CONFIG.obtenerFuenteGiro(claveGiro);
  }
  const clave = String(claveGiro || '').trim().toLowerCase();
  return GIROS_FUENTE_SANS.has(clave)
    ? "'Plus Jakarta Sans', sans-serif"
    : "'Playfair Display', serif";
}

function normalizarHeroFoco(val) {
  const s = String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return HERO_FOCOS_PERMITIDOS.has(s) ? s : 'center';
}

function normalizarHeroOverlay(val) {
  if (val === null || val === undefined || val === '') return 40;
  const num = Number(val);
  if (!Number.isFinite(num)) return 40;
  return Math.min(80, Math.max(0, Math.round(num)));
}

function esUrlBucketNegociosMedia(url, negocioId = null) {
  const raw = String(url || '').trim();
  if (!raw || raw.length > 500 || !/^https:\/\//i.test(raw) || raw.includes('..')) {
    return false;
  }
  try {
    const parsed = new URL(raw);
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
  } catch (_) {
    return false;
  }
}

function esUrlImagenKitVerificada(url) {
  const raw = String(url || '').trim();
  if (!raw || raw.length > 500 || !/^https:\/\//i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function obtenerPlantillaGiro(tipoNegocio) {
  if (window.GIROS_CONFIG && typeof window.GIROS_CONFIG.obtenerGiro === 'function') {
    return window.GIROS_CONFIG.obtenerGiro(tipoNegocio);
  }
  const clave = String(tipoNegocio || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PLANTILLAS_GIRO, clave)
    ? PLANTILLAS_GIRO[clave]
    : PLANTILLAS_GIRO.general;
}

function normalizarHexColor(val) {
  const s = String(val || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return '';
}

function hexToRgbObj(hex) {
  const norm = normalizarHexColor(hex) || '#1B4D3E';
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  };
}

function calcularLuminanciaRelativaRgb({ r, g, b }) {
  const toLinear = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function calcularRatioContrasteRgb(rgbA, rgbB) {
  const lumA = calcularLuminanciaRelativaRgb(rgbA);
  const lumB = calcularLuminanciaRelativaRgb(rgbB);
  const brightest = Math.max(lumA, lumB);
  const darkest = Math.min(lumA, lumB);
  return (brightest + 0.05) / (darkest + 0.05);
}

function mezclarRgbConOverlayOscuro(rgbBase, overlayPct) {
  const alpha = Math.min(0.80, Math.max(0, Number(overlayPct || 0) / 100));
  const overlayRgb = { r: 10, g: 15, b: 13 };
  return {
    r: Math.round(rgbBase.r * (1 - alpha) + overlayRgb.r * alpha),
    g: Math.round(rgbBase.g * (1 - alpha) + overlayRgb.g * alpha),
    b: Math.round(rgbBase.b * (1 - alpha) + overlayRgb.b * alpha)
  };
}

function aplicarContrastePortada(colorPrimarioHex, colorSecundarioHex, overlayPct, tieneImagenActiva) {
  if (!document.documentElement) return;
  const root = document.documentElement.style;
  const rgbPrimario = hexToRgbObj(colorPrimarioHex);
  const rgbSecundario = hexToRgbObj(colorSecundarioHex);
  const rgbBlanco = { r: 255, g: 255, b: 255 };
  const rgbOscuro = { r: 17, g: 24, b: 39 };

  // Si hay foto y el overlay es >= 25%, el filtro oscuro garantiza lectura óptima en texto blanco.
  // Si no hay foto (fondo sólido del kit) o el overlay es muy bajo sobre un color primario muy claro,
  // se evalúa el contraste real del fondo resultante frente a blanco (#FFFFFF) y oscuro (#111827).
  const rgbFondoEfectivo = mezclarRgbConOverlayOscuro(rgbPrimario, overlayPct);
  const contrasteBlanco = calcularRatioContrasteRgb(rgbFondoEfectivo, rgbBlanco);
  const contrasteOscuro = calcularRatioContrasteRgb(rgbFondoEfectivo, rgbOscuro);

  const usarTextoOscuro = (!tieneImagenActiva && contrasteOscuro > contrasteBlanco) ||
    (tieneImagenActiva && overlayPct < 20 && contrasteOscuro > contrasteBlanco + 1.5);

  if (usarTextoOscuro) {
    root.setProperty('--hero-text-color', '#111827');
    root.setProperty('--hero-subtext-color', 'rgba(17, 24, 39, 0.88)');
    root.setProperty('--hero-text-shadow', '0 1px 10px rgba(255, 255, 255, 0.55)');
  } else {
    root.setProperty('--hero-text-color', '#ffffff');
    root.setProperty('--hero-subtext-color', 'rgba(255, 255, 255, 0.92)');
    root.setProperty('--hero-text-shadow', '0 2px 16px rgba(0, 0, 0, 0.52)');
  }

  const btnContrasteBlanco = calcularRatioContrasteRgb(rgbSecundario, rgbBlanco);
  const btnContrasteOscuro = calcularRatioContrasteRgb(rgbSecundario, rgbOscuro);
  root.setProperty('--hero-btn-text-color', btnContrasteOscuro > btnContrasteBlanco + 0.6 ? '#111827' : '#ffffff');
}

function oscurecerHex(hex, factor = 0.2) {
  const norm = normalizarHexColor(hex);
  if (!norm) return hex;
  const darken = (start) => {
    const val = parseInt(norm.slice(start, start + 2), 16);
    return Math.max(0, Math.round(val * (1 - factor))).toString(16).padStart(2, '0');
  };
  return `#${darken(1)}${darken(3)}${darken(5)}`;
}

function hexToRgba(hex, alpha) {
  const norm = normalizarHexColor(hex);
  if (!norm) return `rgba(18, 53, 42, ${alpha})`;
  const clean = norm.slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function aplicarTemaVisual(plantilla) {
  if (!plantilla || !plantilla.colores || !document.documentElement) return;
  const c = plantilla.colores;
  const root = document.documentElement.style;
  root.setProperty('--color-primario', c.primario);
  root.setProperty('--color-secundario', c.acento);
  root.setProperty('--verde-bosque', c.primario);
  root.setProperty('--verde-oscuro', c.secundario);
  root.setProperty('--dorado-pan', c.acento);
  root.setProperty('--dorado-hover', c.acentoHover || c.acento);
  root.setProperty('--fuente-titulo', obtenerFuenteGiro(plantilla.clave));
  root.setProperty('--hero-foco', 'center');
  root.setProperty('--hero-overlay-alpha', '0.40');
  if (c.fondoSuave) root.setProperty('--crema-fondo', c.fondoSuave);
  if (c.fondoClaro) root.setProperty('--crema-claro', c.fondoClaro);
  root.setProperty('--hero-overlay-inicio', hexToRgba(c.secundario, 0.62));
  root.setProperty('--hero-overlay-fin', hexToRgba(c.secundario, 0.84));
  root.setProperty('--hero-badge-bg', hexToRgba(c.acento, 0.28));
  aplicarContrastePortada(c.primario, c.acento, 40, Boolean(plantilla.heroImagen));

  const metaTheme = $('#metaThemeColor');
  if (metaTheme) metaTheme.setAttribute('content', c.primario);
}

// Clave dinámica de carrito por tienda para aislar inventarios de clientes
function getCartKey() {
  const slug = (window.negocioActual && window.negocioActual.slug) ? window.negocioActual.slug : 'don-roberto';
  return `carrito_${slug}`;
}

function saveCart() {
  localStorage.setItem(getCartKey(), JSON.stringify(cart));
}

function loadCart() {
  const key = getCartKey();
  let stored = localStorage.getItem(key);
  // Retrocompatibilidad: si es don-roberto y aún no tiene carrito_don-roberto, migra desde donRobertoCart_v1
  if (!stored && (key === 'carrito_don-roberto' || !window.negocioActual)) {
    stored = localStorage.getItem('donRobertoCart_v1');
  }
  try {
    cart = stored ? JSON.parse(stored) : [];
  } catch (e) {
    cart = [];
  }
  renderCart();
  updateCartCount();
}

function formatPhone(num) {
  const clean = String(num || '').replace(/\D/g, '');
  if (clean.length === 9) {
    return `${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6)}`;
  }
  if (clean.startsWith('51') && clean.length === 11) {
    const local = clean.slice(2);
    return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }
  return num || '';
}

// =============================================================================
// RESOLUCIÓN DE INQUILINO (TENANT RESOLVER) POR URL
// =============================================================================
const TIMEOUT_CARGA_NEGOCIO_MS = 12000;
let pantallaErrorMostrada = false;

async function initTenant() {
  const params = new URLSearchParams(window.location.search);
  const slugActual = (params.get('tienda') || 'don-roberto').trim().toLowerCase();

  if (!supabaseClient) {
    console.error('Cliente de Supabase no disponible.');
    mostrarTiendaNoDisponible(slugActual, 'conexion');
    return;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timeoutId = null;
  let cargaNegocioResuelta = false;
  const sentinelTimeout = { __timeout: true };

  let consulta = supabaseClient.rpc('obtener_tienda_publica', { p_slug: slugActual });

  if (controller && typeof consulta.abortSignal === 'function') {
    consulta = consulta.abortSignal(controller.signal);
  }

  const consultaPromise = Promise.resolve(consulta);
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => {
      if (cargaNegocioResuelta || pantallaErrorMostrada) return;
      resolve(sentinelTimeout);
      if (controller) controller.abort();
    }, TIMEOUT_CARGA_NEGOCIO_MS);
  });

  try {
    const resultado = await Promise.race([consultaPromise, timeoutPromise]);
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }

    if (pantallaErrorMostrada) return;

    // Caso 1a: Tiempo máximo de espera (12 s) agotado -> fallo de conexión
    if (resultado && resultado.__timeout) {
      consultaPromise.catch(() => {});
      cargaNegocioResuelta = true;
      console.error('Tiempo de espera agotado (12 s) al cargar la tienda.');
      mostrarTiendaNoDisponible(slugActual, 'conexion');
      return;
    }

    cargaNegocioResuelta = true;
    const { data: negocio, error } = resultado || {};

    // Caso 1b: Error de red o de la API -> fallo de conexión
    if (error) {
      console.error('Error de conexión o API al cargar la tienda:', error);
      mostrarTiendaNoDisponible(slugActual, 'conexion');
      return;
    }

    // Caso 2: Respuesta correcta sin filas (tienda inexistente o inactiva por RLS)
    if (!negocio || !negocio.id) {
      console.warn('Tienda no disponible o inactiva.');
      mostrarTiendaNoDisponible(slugActual);
      return;
    }

    // Caso 3: Tienda activa cargada correctamente
    if (pagosNegocioCacheOwnerId && String(pagosNegocioCacheOwnerId) !== String(negocio.id)) {
      pagosNegocioCache.clear();
      pagosCargaPromesaActual = null;
      estadoPagosActual = 'idle';
      datosPagosActual = null;
      pagosCargaSeq++;
    }
    pagosNegocioCacheOwnerId = String(negocio.id);
    window.negocioActual = negocio;
    catalogoProductos = [];
    catalogoCargado = false;

    // Hidratar plantilla visual, colores, hero y categorías iniciales antes de renderizar catálogo
    hidratarDOM(negocio);

    // Cargar carrito específico para esta tienda
    loadCart();
  } catch (err) {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    cargaNegocioResuelta = true;
    if (pantallaErrorMostrada) return;
    // Caso 1c: Promesa rechazada por fallo de red o cliente
    console.error('Error al inicializar la tienda:', err);
    mostrarTiendaNoDisponible(slugActual, 'conexion');
    return;
  }

  // Cargar catálogo de productos filtrado por negocio_id
  try {
    await loadProducts();
  } catch (prodErr) {
    console.error('Error al cargar productos del negocio:', prodErr);
    showToast('Error cargando el catálogo', 'danger');
  }
}

function mostrarTiendaNoDisponible(slug, motivo = 'no-disponible') {
  if (pantallaErrorMostrada) return;
  pantallaErrorMostrada = true;

  aplicarTemaVisual(PLANTILLAS_GIRO.general);

  const esConexion = motivo === 'conexion';
  const titulo = esConexion ? 'No pudimos cargar la tienda' : 'Tienda no disponible';
  const tituloDocumento = esConexion ? 'No se pudo cargar la tienda' : 'Tienda no disponible';
  const mensaje = esConexion
    ? 'Revisa tu conexión a internet e inténtalo de nuevo.'
    : 'El enlace que abriste no corresponde a una tienda activa. Puede que la dirección esté mal escrita o que la tienda esté temporalmente fuera de servicio.';
  const textoBoton = esConexion ? 'Reintentar' : 'Intentar de nuevo';
  const icono = esConexion ? '📡' : '🏪';

  document.title = tituloDocumento;

  if (document.head && !document.querySelector('meta[name="robots"]')) {
    const metaRobots = document.createElement('meta');
    metaRobots.setAttribute('name', 'robots');
    metaRobots.setAttribute('content', 'noindex');
    document.head.appendChild(metaRobots);
  }

  // Ocultar catálogo, hero, locales, delivery y accesos WhatsApp para prevenir errores
  ['#carta', '#locales', '#delivery', '#navWhatsappBtn', '#floatWhatsappBtn', '.navbar .btn-whatsapp-nav', '.whatsapp-float'].forEach(sel => {
    const el = $(sel);
    if (el) el.classList.add('d-none');
  });

  const heroSection = $('#inicio');
  if (heroSection) heroSection.classList.add('d-none');

  const existente = $('#tiendaNoDisponibleBanner');
  if (existente) existente.remove();

  // Insertar contenedor neutral accesible sin exponer slug ni detalles técnicos
  const alertDiv = document.createElement('div');
  alertDiv.id = 'tiendaNoDisponibleBanner';
  alertDiv.className = 'container my-5 py-5 text-center';
  alertDiv.setAttribute('role', 'alert');
  alertDiv.innerHTML = `
    <div class="card shadow-sm border-0 p-5 mx-auto" style="max-width: 540px; border-radius: 16px; background-color: #ffffff;">
      <div class="mb-3" id="tiendaEstadoIcono" style="font-size: 3.5rem;" aria-hidden="true"></div>
      <h2 class="fw-bold mb-2" id="tiendaEstadoTitulo" style="color: var(--verde-bosque);"></h2>
      <p class="text-muted mb-4" id="tiendaEstadoMensaje"></p>
      <div class="d-flex justify-content-center">
        <button type="button" id="btnReintentarTienda" class="btn btn-whatsapp-nav px-4 py-2">
          <i class="bi bi-arrow-clockwise me-1" aria-hidden="true"></i> <span id="btnReintentarTiendaTexto"></span>
        </button>
      </div>
      <p class="text-muted small mt-3 mb-0 d-none" id="tiendaEstadoNota"></p>
    </div>
  `;

  $('#tiendaEstadoIcono', alertDiv).textContent = icono;
  $('#tiendaEstadoTitulo', alertDiv).textContent = titulo;
  $('#tiendaEstadoMensaje', alertDiv).textContent = mensaje;
  $('#btnReintentarTiendaTexto', alertDiv).textContent = textoBoton;

  if (!esConexion) {
    const notaEl = $('#tiendaEstadoNota', alertDiv);
    notaEl.textContent = 'Si el problema continúa, contacta al negocio que te compartió el enlace.';
    notaEl.classList.remove('d-none');
  }

  const btnReintentar = $('#btnReintentarTienda', alertDiv);
  if (btnReintentar) {
    btnReintentar.addEventListener('click', () => {
      window.location.reload();
    });
  }

  const mainNav = $('nav.navbar');
  if (mainNav && mainNav.parentNode) {
    mainNav.parentNode.insertBefore(alertDiv, mainNav.nextSibling);
  } else {
    document.body.prepend(alertDiv);
  }
}

// =============================================================================
// HIDRATACIÓN DINÁMICA DEL DOM (PLANTILLA DE GIRO, MARCA, LOGO Y CONTACTO)
// =============================================================================
function obtenerCategoriasCatalogo(productos, plantilla) {
  // 5.1: categoriasDefault del kit NO se siembra en la tienda pública;
  // solo se muestran las categorías reales que existen en los productos del negocio.
  if (!productos || productos.length === 0) {
    return [];
  }

  const sugeridas = Array.isArray(plantilla?.categoriasDefault) ? plantilla.categoriasDefault : [];
  const existentesMap = new Map();

  productos.forEach(p => {
    const limpia = String(p?.categoria || '').trim();
    if (!limpia) return;
    const key = limpia.toLowerCase();
    if (!existentesMap.has(key)) {
      existentesMap.set(key, limpia);
    }
  });

  const resultado = [];
  const incluidos = new Set();

  // Respetar el orden tradicional del giro para las categorías que sí tienen productos reales
  sugeridas.forEach(catSug => {
    const key = String(catSug || '').trim().toLowerCase();
    if (key && existentesMap.has(key) && !incluidos.has(key)) {
      incluidos.add(key);
      resultado.push(existentesMap.get(key));
    }
  });

  // Agregar cualquier categoría personalizada creada por el dueño
  for (const [key, nombreCat] of existentesMap.entries()) {
    if (!incluidos.has(key)) {
      incluidos.add(key);
      resultado.push(nombreCat);
    }
  }

  return resultado;
}

function obtenerEtiquetaCategoria(categoria, plantilla) {
  if (categoria === 'Todos') return 'Todos';
  const labels = plantilla?.etiquetasCategoria;
  if (labels) {
    if (labels[categoria]) return labels[categoria];
    const targetKey = String(categoria || '').trim().toLowerCase();
    for (const [k, v] of Object.entries(labels)) {
      if (k.toLowerCase() === targetKey) return v;
    }
  }
  return categoria;
}

function renderCategoryPills(categorias, plantilla) {
  const menu = $('#category-menu');
  if (!menu) return;

  const opciones = ['Todos', ...categorias];
  if (!opciones.some(c => c.toLowerCase() === String(categoriaActiva || '').toLowerCase())) {
    categoriaActiva = 'Todos';
  }

  menu.innerHTML = opciones.map(cat => {
    const active = cat.toLowerCase() === categoriaActiva.toLowerCase() ? 'active' : '';
    const label = obtenerEtiquetaCategoria(cat, plantilla);
    return `<button type="button" class="category-pill ${active}" data-category="${escHtml(cat)}">${escHtml(label)}</button>`;
  }).join('');
}

function esHostGoogleMapsOficial(parsed) {
  if (!parsed || parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.href.length > 1000 || parsed.href.includes('..')) return false;
  const host = parsed.hostname.toLowerCase();
  if (/^(www\.|maps\.)?google\.(com(\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})$/i.test(host)) {
    return true;
  }
  if (host === 'maps.app.goo.gl') return true;
  if (host === 'goo.gl' && /^\/maps(\/|$)/i.test(parsed.pathname)) return true;
  return false;
}

function analizarUrlMapaTienda(valorBruto) {
  let raw = String(valorBruto || '').trim();
  if (!raw) return { url: '', modo: 'vacio' };

  const iframeMatch = raw.match(/<iframe[^>]+src\s*=\s*["']([^"']+)["']/i);
  if (iframeMatch && iframeMatch[1]) {
    raw = iframeMatch[1].trim();
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return { url: '', modo: 'vacio' };
  }

  if (!esHostGoogleMapsOficial(parsed)) {
    return { url: '', modo: 'vacio' };
  }

  const host = parsed.hostname.toLowerCase();
  const esHostGoogle = /^(www\.|maps\.)?google\.(com(\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})$/i.test(host);
  const esEmbed = esHostGoogle && (
    /\/maps\/embed/i.test(parsed.pathname) ||
    parsed.searchParams.get('output') === 'embed'
  );

  return {
    url: parsed.href,
    modo: esEmbed ? 'embed' : 'link'
  };
}

function renderUbicacion(negocio, waUrl) {
  const container = $('#localesContainer');
  if (!container) return;

  const direccion = String(negocio?.direccion || '').trim();
  const nombreNegocio = String(negocio?.nombre || 'Nuestra Tienda').trim();
  const mapa = analizarUrlMapaTienda(negocio?.google_maps_url || '');
  const kicker = $('#localesKicker');
  const titulo = $('#localesTitulo');

  if (mapa.modo === 'embed') {
    if (kicker) kicker.textContent = 'Ubicación Exacta';
    if (titulo) titulo.textContent = 'Visítanos en Nuestro Local';
    container.innerHTML = `
      <div class="col-lg-8">
        <div class="card-location">
          <h3 class="h4 fw-bold mb-2">${escHtml(nombreNegocio)}</h3>
          ${direccion
            ? `<p class="text-muted mb-3"><i class="bi bi-geo-alt-fill text-danger me-1"></i> <strong>${escHtml(direccion)}</strong></p>`
            : '<p class="text-muted mb-3"><i class="bi bi-geo-alt-fill text-danger me-1"></i> Ubícanos fácilmente en el mapa</p>'}
          <div class="map-container">
            <iframe src="${escHtml(mapa.url)}" width="100%" height="100%" style="border:0;" allowfullscreen="" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (mapa.modo === 'link') {
    if (kicker) kicker.textContent = 'Ubicación Exacta';
    if (titulo) titulo.textContent = 'Cómo Llegar a Nuestro Local';
    container.innerHTML = `
      <div class="col-lg-8">
        <div class="card-location text-center p-4 p-md-5">
          <i class="bi bi-geo-alt-fill text-danger fs-1 mb-3 d-block"></i>
          <h3 class="h4 fw-bold mb-2">${escHtml(nombreNegocio)}</h3>
          ${direccion
            ? `<p class="text-muted mb-4">${escHtml(direccion)}</p>`
            : '<p class="text-muted mb-4">Encuentra nuestra ubicación exacta en Google Maps.</p>'}
          <a href="${escHtml(mapa.url)}" target="_blank" rel="noopener noreferrer" class="btn rounded-pill px-4 py-2 fw-bold text-white" style="background-color: var(--verde-bosque); border-color: var(--verde-bosque);">
            <i class="bi bi-map-fill me-2"></i>Abrir ubicación en Google Maps
          </a>
        </div>
      </div>
    `;
    return;
  }

  if (direccion) {
    if (kicker) kicker.textContent = 'Ubicación Exacta';
    if (titulo) titulo.textContent = 'Dirección del Local';
    container.innerHTML = `
      <div class="col-lg-8">
        <div class="card-location text-center p-4 p-md-5">
          <i class="bi bi-shop fs-1 mb-3 d-block" style="color: var(--verde-bosque);"></i>
          <h3 class="h4 fw-bold mb-2">${escHtml(nombreNegocio)}</h3>
          <p class="fs-5 text-muted mb-4"><i class="bi bi-geo-alt-fill text-danger me-1"></i> ${escHtml(direccion)}</p>
          ${waUrl
            ? `<a href="${escHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline-success rounded-pill px-4 py-2 fw-semibold"><i class="bi bi-whatsapp me-2"></i>Consultar referencias por WhatsApp</a>`
            : ''}
        </div>
      </div>
    `;
    return;
  }

  if (kicker) kicker.textContent = 'Modalidad de Atención';
  if (titulo) titulo.textContent = 'Pedidos y Entregas';
  container.innerHTML = `
    <div class="col-lg-8">
      <div class="card-location text-center p-4 p-md-5">
        <i class="bi bi-truck fs-1 mb-3 d-block" style="color: var(--dorado-pan);"></i>
        <h3 class="h4 fw-bold mb-2">Atención Online y Delivery</h3>
        <p class="text-muted mb-4">Coordina tu entrega directamente por WhatsApp.</p>
        ${waUrl
          ? `<a href="${escHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-success rounded-pill px-4 py-2 fw-bold"><i class="bi bi-whatsapp me-2"></i>Coordinar por WhatsApp</a>`
          : ''}
      </div>
    </div>
  `;
}

function aplicarPortadaHero(negocio, plantilla) {
  const root = document.documentElement ? document.documentElement.style : null;
  const heroBg = $('#heroImagenFondo');
  const heroImg = $('#heroImagenElemento');
  const colorPrimarioEfectivo = normalizarHexColor(negocio?.color_primario) || plantilla.colores.primario;
  const colorSecundarioEfectivo = normalizarHexColor(negocio?.color_secundario) || plantilla.colores.acento;
  const foco = normalizarHeroFoco(negocio?.hero_foco);
  const overlayPct = normalizarHeroOverlay(negocio?.hero_overlay);
  const overlayAlpha = (overlayPct / 100).toFixed(2);

  if (root) {
    root.setProperty('--hero-foco', foco);
    root.setProperty('--hero-overlay-alpha', overlayAlpha);
  }

  if (heroBg) {
    heroBg.style.backgroundImage = 'none';
    heroBg.style.backgroundColor = colorPrimarioEfectivo;
  }

  // Prioridad 5.1:
  // 1) negocios.hero_imagen_url (foto del dueño validada contra el bucket negocios-media del proyecto)
  // 2) heroImagen del kit del giro (si existe y fue verificada)
  // 3) fondo de color sólido del kit (sin emojis ni degradados llamativos)
  const urlDueno = esUrlBucketNegociosMedia(negocio?.hero_imagen_url, negocio?.id)
    ? String(negocio.hero_imagen_url).trim()
    : '';
  const urlKit = esUrlImagenKitVerificada(plantilla?.heroImagen)
    ? String(plantilla.heroImagen).trim()
    : '';

  if (!heroImg) {
    aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, false);
    return;
  }

  heroImg.style.objectFit = 'cover';
  heroImg.style.objectPosition = foco;
  heroImg.alt = String(negocio?.nombre || 'Portada de la tienda');

  const activarFondoColorKit = () => {
    heroImg.onerror = null;
    heroImg.onload = null;
    heroImg.classList.add('d-none');
    heroImg.removeAttribute('src');
    aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, false);
  };

  const activarImagenKit = () => {
    if (!urlKit) {
      activarFondoColorKit();
      return;
    }
    heroImg.onerror = () => activarFondoColorKit();
    heroImg.onload = () => {
      heroImg.classList.remove('d-none');
      aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, true);
    };
    heroImg.classList.remove('d-none');
    heroImg.src = urlKit;
    aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, true);
  };

  if (urlDueno) {
    heroImg.onerror = () => activarImagenKit();
    heroImg.onload = () => {
      heroImg.classList.remove('d-none');
      aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, true);
    };
    heroImg.classList.remove('d-none');
    heroImg.src = urlDueno;
    aplicarContrastePortada(colorPrimarioEfectivo, colorSecundarioEfectivo, overlayPct, true);
  } else if (urlKit) {
    activarImagenKit();
  } else {
    activarFondoColorKit();
  }
}

function aplicarCustomOverrides(negocio) {
  if (!negocio || !document.documentElement) return;
  const root = document.documentElement.style;
  const plantilla = window.plantillaActual || obtenerPlantillaGiro(negocio.tipo_negocio);
  const logoBadge = $('#navbarLogoBadge') || $('.logo-badge-circle');
  const heroEmblemVisual = $('#heroEmblemVisual');

  // 1. Sobrescritura de Logo en Header y Emblema del Hero (sin usar innerHTML con la URL)
  const customLogo = String(negocio.logo_url || '').trim() ? safeImgUrl(negocio.logo_url, '') : '';
  if (customLogo) {
    if (logoBadge) {
      logoBadge.textContent = '';
      const imgNav = document.createElement('img');
      imgNav.src = customLogo;
      imgNav.alt = String(negocio.nombre || '');
      imgNav.style.cssText = 'width: 38px; height: 38px; object-fit: contain; border-radius: 50%;';
      logoBadge.appendChild(imgNav);
    }
    if (heroEmblemVisual) {
      heroEmblemVisual.textContent = '';
      const imgHeroLogo = document.createElement('img');
      imgHeroLogo.src = customLogo;
      imgHeroLogo.alt = String(negocio.nombre || '');
      imgHeroLogo.style.cssText = 'width: 58px; height: 58px; object-fit: contain; border-radius: 50%; margin-bottom: 4px;';
      heroEmblemVisual.appendChild(imgHeroLogo);
    }
  }

  // 2. Sobrescritura de Color Primario (marca, títulos, pills y fondo oscuro derivado)
  const customPrimario = normalizarHexColor(negocio.color_primario);
  if (customPrimario) {
    const primarioOscuro = oscurecerHex(customPrimario, 0.22);
    root.setProperty('--color-primario', customPrimario);
    root.setProperty('--verde-bosque', customPrimario);
    root.setProperty('--verde-oscuro', primarioOscuro);
    root.setProperty('--hero-overlay-inicio', hexToRgba(primarioOscuro, 0.62));
    root.setProperty('--hero-overlay-fin', hexToRgba(primarioOscuro, 0.84));
    const metaTheme = $('#metaThemeColor');
    if (metaTheme) metaTheme.setAttribute('content', customPrimario);
  }

  // 3. Sobrescritura de Color Secundario (botones, badges y acentos derivados)
  const customSecundario = normalizarHexColor(negocio.color_secundario);
  if (customSecundario) {
    root.setProperty('--color-secundario', customSecundario);
    root.setProperty('--dorado-pan', customSecundario);
    root.setProperty('--dorado-hover', oscurecerHex(customSecundario, 0.16));
    root.setProperty('--hero-badge-bg', hexToRgba(customSecundario, 0.28));
  }

  // 4. Prioridad de Portada (1: hero_imagen_url del dueño -> 2: heroImagen del kit -> 3: fondo color del kit)
  aplicarPortadaHero(negocio, plantilla);

  // 5. Sobrescritura de Título del Hero
  const customTitulo = String(negocio.hero_titulo_custom || '').trim();
  if (customTitulo && $('#heroTitulo')) {
    $('#heroTitulo').textContent = customTitulo.slice(0, 140);
  }

  // 6. Sobrescritura de Subtítulo del Hero
  const customSubtitulo = String(negocio.hero_subtitulo_custom || '').trim();
  if (customSubtitulo && $('#heroSubtitulo')) {
    $('#heroSubtitulo').textContent = customSubtitulo.slice(0, 160);
  }
}

function hidratarDOM(negocio) {
  // FASE 1 (Base): Evaluar rubro y aplicar plantilla por defecto (cero cambios si overrides están en NULL)
  const plantilla = obtenerPlantillaGiro(negocio.tipo_negocio);
  window.plantillaActual = plantilla;
  categoriaActiva = 'Todos';
  textoBusquedaCatalogo = '';
  if ($('#catalogSearchInput')) $('#catalogSearchInput').value = '';

  // 0. Aplicar paleta de colores base de la plantilla en :root
  aplicarTemaVisual(plantilla);

  // 1. Título y meta descripción de la pestaña
  const subtituloMeta = String(negocio.hero_subtitulo_custom || '').trim() || plantilla.subtitulo;
  document.title = `${negocio.nombre} - Catálogo Online`;
  const metaDesc = $('meta[name="description"]');
  if (metaDesc) {
    metaDesc.setAttribute('content', `${negocio.nombre} - ${subtituloMeta}`);
  }

  // 2. Nombre de la marca y subtítulo en Navbar
  const brandName = $('.brand-main-name');
  if (brandName) brandName.textContent = negocio.nombre;

  const brandSubName = $('#brandSubName');
  if (brandSubName) brandSubName.textContent = plantilla.subtituloMarca;

  // 3. Logo fallback base en Header y Emblema del Hero (Fase 2 lo sobrescribe si hay logo_url)
  const logoBadge = $('#navbarLogoBadge') || $('.logo-badge-circle');
  const heroEmblemVisual = $('#heroEmblemVisual');
  if (plantilla.usaHornoSvg) {
    if (logoBadge) logoBadge.innerHTML = '<svg width="38" height="26"><use href="#horno-don-roberto"></use></svg>';
    if (heroEmblemVisual) heroEmblemVisual.innerHTML = '<svg width="65" height="42"><use href="#horno-don-roberto"></use></svg>';
  } else {
    if (logoBadge) logoBadge.innerHTML = `<i class="bi ${escHtml(plantilla.icono)} fs-5"></i>`;
    if (heroEmblemVisual) heroEmblemVisual.innerHTML = `<i class="bi ${escHtml(plantilla.icono)} fs-1"></i>`;
  }

  // 4. Hidratación base del Hero (sin parpadeo)
  const heroEmblemTitle = $('.hero-logo-emblem .emblem-title');
  if (heroEmblemTitle) heroEmblemTitle.textContent = negocio.nombre;
  const heroEmblemSub = $('#heroEmblemSub');
  if (heroEmblemSub) heroEmblemSub.textContent = plantilla.subtituloMarca.replace(/•/g, '').trim();

  const heroBadge = $('#heroBadge');
  if (heroBadge) {
    heroBadge.innerHTML = `<i class="bi ${escHtml(plantilla.badgeIcon)} me-1"></i> ${escHtml(plantilla.badge)}`;
  }

  const heroTitulo = $('#heroTitulo');
  if (heroTitulo) heroTitulo.textContent = plantilla.titulo;

  const heroSubtitulo = $('#heroSubtitulo');
  if (heroSubtitulo) heroSubtitulo.textContent = plantilla.subtitulo;

  const heroPrimaryBtn = $('#heroPrimaryBtn');
  if (heroPrimaryBtn) {
    heroPrimaryBtn.innerHTML = `<i class="bi bi-journal-richtext me-1"></i> ${escHtml(plantilla.textoHeroBtn)}`;
  }

  const navCartaLink = $('#navCartaLink');
  if (navCartaLink) navCartaLink.textContent = plantilla.textoNavCarta;

  // FASE 2 (Custom Overrides): Sobrescribir selectivamente solo campos personalizados no vacíos
  aplicarCustomOverrides(negocio);

  const metaTheme = $('#metaThemeColor');
  if (metaTheme) {
    const colorTema = (negocio.color_primario && /^#[0-9a-f]{6}$/i.test(negocio.color_primario))
      ? negocio.color_primario
      : (plantilla.colores?.primario || '#1B4D3E');
    metaTheme.setAttribute('content', colorTema);
  }

  const heroSection = $('#inicio');
  if (heroSection) heroSection.classList.add('is-hydrated');

  // 5. Encabezado del catálogo (sin sembrar categoriasDefault; las pestañas se generan de los productos reales)
  if ($('#cartaSubtitulo')) $('#cartaSubtitulo').textContent = plantilla.cartaSubtitulo;
  if ($('#cartaTitulo')) $('#cartaTitulo').textContent = plantilla.cartaTitulo;
  renderCategoryPills([], plantilla);

  // 6. Configuración dinámica de enlaces, Navbar, Footer y WhatsApp (sin fallback global)
  const cleanPhone = String(negocio.whatsapp || '').replace(/\D/g, '');
  const hasWhatsapp = cleanPhone.length >= 6;
  const formattedPhone = hasWhatsapp ? formatPhone(cleanPhone) : '';
  const waBaseUrl = hasWhatsapp
    ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent('Hola ' + negocio.nombre + ', quisiera hacer un pedido')}`
    : '';

  renderUbicacion(negocio, waBaseUrl);

  const navWaBtn = $('#navWhatsappBtn') || $('.navbar .btn-whatsapp-nav');
  if (navWaBtn) {
    if (hasWhatsapp) {
      navWaBtn.href = waBaseUrl;
      navWaBtn.target = '_blank';
      navWaBtn.rel = 'noopener noreferrer';
      navWaBtn.innerHTML = `<i class="bi bi-whatsapp me-1"></i> Pedir al ${escHtml(formattedPhone)}`;
      navWaBtn.classList.remove('d-none');
    } else {
      navWaBtn.removeAttribute('href');
      navWaBtn.removeAttribute('target');
      navWaBtn.classList.add('d-none');
    }
  }

  const floatWa = $('#floatWhatsappBtn') || $('.whatsapp-float');
  if (floatWa) {
    if (hasWhatsapp) {
      floatWa.href = waBaseUrl;
      floatWa.target = '_blank';
      floatWa.rel = 'noopener noreferrer';
      floatWa.classList.remove('d-none');
    } else {
      floatWa.removeAttribute('href');
      floatWa.removeAttribute('target');
      floatWa.classList.add('d-none');
    }
  }

  const deliveryCardTitle = $('#deliveryCardTitle');
  const deliveryWaText = $('#delivery .fs-3.fw-bold');
  const deliveryWaLink = $('#deliveryWhatsappBtn') || $('#delivery a.btn-whatsapp-nav');
  if (hasWhatsapp) {
    if (deliveryCardTitle) deliveryCardTitle.textContent = 'Pedidos Directos por WhatsApp';
    if (deliveryWaText) {
      deliveryWaText.innerHTML = `<i class="bi bi-whatsapp text-success me-1"></i> ${escHtml(formattedPhone)}`;
    }
    if (deliveryWaLink) {
      deliveryWaLink.href = `https://wa.me/${cleanPhone}`;
      deliveryWaLink.target = '_blank';
      deliveryWaLink.rel = 'noopener noreferrer';
      deliveryWaLink.classList.remove('d-none');
    }
  } else {
    if (deliveryCardTitle) deliveryCardTitle.textContent = 'Pedidos Directos en Catálogo';
    if (deliveryWaText) {
      deliveryWaText.innerHTML = '<i class="bi bi-bag-check text-success me-1"></i> Compra Online';
    }
    if (deliveryWaLink) {
      deliveryWaLink.removeAttribute('href');
      deliveryWaLink.removeAttribute('target');
      deliveryWaLink.classList.add('d-none');
    }
  }

  const footerTitle = $('footer h4');
  if (footerTitle) footerTitle.textContent = negocio.nombre;

  const footerBrandSub = $('#footerBrandSub');
  if (footerBrandSub) footerBrandSub.textContent = plantilla.subtituloMarca.replace(/•/g, '').trim().toUpperCase();

  const footerDescripcion = $('#footerDescripcion');
  if (footerDescripcion) footerDescripcion.textContent = plantilla.descripcionFooter;

  const footerLogoIcon = $('#footerLogoIcon');
  if (footerLogoIcon) {
    footerLogoIcon.innerHTML = plantilla.usaHornoSvg
      ? '<svg width="52" height="36"><use href="#horno-don-roberto"></use></svg>'
      : `<i class="bi ${escHtml(plantilla.icono)} fs-1"></i>`;
  }

  const footerCopy = $('footer .opacity-75.small');
  if (footerCopy) {
    footerCopy.textContent = `© ${new Date().getFullYear()} ${negocio.nombre}. Todos los derechos reservados.`;
  }

  const footerEmailLi = $('#footerEmailLi');
  if (footerEmailLi) {
    const emailContacto = String(negocio.email_contacto || '').trim();
    if (emailContacto) {
      footerEmailLi.classList.remove('d-none');
      footerEmailLi.innerHTML = `<i class="bi bi-envelope me-2 text-warning"></i> ${escHtml(emailContacto)}`;
    } else {
      footerEmailLi.classList.add('d-none');
      footerEmailLi.textContent = '';
    }
  }

  const footerUbicacionLi = $('#footerUbicacionLi');
  if (footerUbicacionLi) {
    const textoUbicacionFooter = String(negocio.direccion || '').trim() || 'Atención Online y Delivery';
    footerUbicacionLi.innerHTML = `<i class="bi bi-geo-alt me-2 text-warning"></i> ${escHtml(textoUbicacionFooter)}`;
  }

  const footerWaLi = $('#footerWhatsappLi');
  if (footerWaLi) {
    if (hasWhatsapp) {
      footerWaLi.classList.remove('d-none');
      footerWaLi.innerHTML = `<i class="bi bi-whatsapp me-2 text-warning"></i> ${escHtml(formattedPhone)}`;
    } else {
      footerWaLi.classList.add('d-none');
      footerWaLi.textContent = '';
    }
  }
}

// =============================================================================
// CARGA DE PRODUCTOS Y RENDERIZADO DINÁMICO POR PLANTILLA DE GIRO
// =============================================================================
function obtenerSvgPlaceholderProducto(size = 28) {
  return `<svg class="product-placeholder-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>`;
}

function crearPlaceholderProductoHtml(prod, plantilla) {
  const etiqueta = escHtml(prod?.categoria || window.negocioActual?.nombre || 'Catálogo');
  const svgIcono = plantilla?.usaHornoSvg
    ? '<svg class="product-placeholder-svg" width="34" height="22" aria-hidden="true"><use href="#horno-don-roberto"></use></svg>'
    : obtenerSvgPlaceholderProducto(28);
  return `
    <div class="product-img-placeholder" aria-hidden="true">
      <div class="product-img-placeholder-circle">
        ${svgIcono}
      </div>
      <span class="product-img-placeholder-label">${etiqueta}</span>
    </div>
  `;
}

function obtenerStockProducto(prod) {
  const raw = Number(prod?.stock ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

function obtenerStockDisponiblePorId(prodId) {
  const prod = catalogoProductos.find(p => String(p.id) === String(prodId));
  if (catalogoCargado) {
    return prod ? obtenerStockProducto(prod) : 0;
  }
  if (prod) return obtenerStockProducto(prod);
  const item = cart.find(i => String(i.id) === String(prodId));
  return item && item.stock !== undefined ? obtenerStockProducto(item) : Infinity;
}

const ETIQUETAS_PROMO_MAP = {
  mas_vendido: { text: '🔥 Más vendido', cls: 'promo-mas_vendido' },
  oferta: { text: '🏷️ Oferta', cls: 'promo-oferta' },
  nuevo: { text: '✨ Nuevo', cls: 'promo-nuevo' },
  recomendado: { text: '⭐ Recomendado', cls: 'promo-recomendado' },
  edicion_limitada: { text: '⏳ Limitado', cls: 'promo-edicion_limitada' }
};

function calcularAhorroPorcentaje(precio, precioAnterior) {
  const p = Number(precio || 0);
  const pa = Number(precioAnterior || 0);
  if (!Number.isFinite(p) || !Number.isFinite(pa) || p <= 0 || pa <= p) return 0;
  return Math.round(((pa - p) / pa) * 100);
}

function crearTarjetaProductoHtml(prod, plantilla) {
  const imgUrl = safeImgUrl(prod.imagen_url, '');
  const categoriaBadge = prod.categoria
    ? `<span class="badge-floating">${escHtml(prod.categoria)}</span>`
    : '';
  const placeholderHtml = crearPlaceholderProductoHtml(prod, plantilla);
  const stockReal = obtenerStockProducto(prod);
  const agotado = stockReal <= 0;
  const etiquetaCfg = ETIQUETAS_PROMO_MAP[String(prod.etiqueta_destacada || '').trim().toLowerCase()] || null;
  const pctDesc = calcularAhorroPorcentaje(prod.precio, prod.precio_anterior);

  let badgeDerecha = '';
  if (agotado) {
    badgeDerecha = '<span class="badge-agotado">Agotado</span>';
  } else if (etiquetaCfg) {
    badgeDerecha = `<span class="badge-promo-destacada ${etiquetaCfg.cls}">${escHtml(etiquetaCfg.text)}</span>`;
  } else if (pctDesc >= 5) {
    badgeDerecha = `<span class="badge-promo-destacada promo-oferta">-${pctDesc}% OFF</span>`;
  }

  const presentacionHtml = prod.presentacion
    ? `<span class="product-presentacion">${escHtml(prod.presentacion)}</span>`
    : '';

  const esEscaso = !agotado && stockReal <= 5;
  const scarcityHtml = esEscaso
    ? `<div class="mb-1"><span class="product-scarcity"><i class="bi bi-fire"></i> ¡Últimas ${stockReal} u.!</span></div>`
    : '';

  const precioBloqueHtml = pctDesc > 0
    ? `<div class="product-price-group">
        <div class="product-price-old-row">
          <span class="product-price-old">${formatPrice(prod.precio_anterior)}</span>
          <span class="product-discount-pill">-${pctDesc}%</span>
        </div>
        <span class="product-price">${formatPrice(prod.precio)}</span>
      </div>`
    : `<div class="product-price-group"><span class="product-price">${formatPrice(prod.precio)}</span></div>`;

  const botonAccion = agotado
    ? '<button type="button" class="btn-order-item btn-order-item-disabled" disabled aria-disabled="true"><i class="bi bi-x-circle"></i> Agotado</button>'
    : `<button type="button" class="btn-order-item btn-add-cart" data-id="${escHtml(prod.id)}" data-name="${escHtml(prod.nombre)}" data-price="${escHtml(prod.precio)}" data-img="${escHtml(imgUrl)}" data-stock="${escHtml(stockReal)}"><i class="bi bi-cart-plus"></i> Agregar</button>`;

  return `
    <div class="col-sm-6 col-lg-3">
      <div class="product-card${agotado ? ' product-card-agotado' : ''}" data-quickview-id="${escHtml(prod.id)}">
        <div class="product-img-wrapper product-card-clickable" data-prod-img-wrap="${escHtml(prod.id)}">
          ${categoriaBadge}
          ${badgeDerecha}
          ${placeholderHtml}
        </div>
        <div class="product-body">
          <div>
            ${presentacionHtml}
            <h4 class="product-title product-card-clickable">${escHtml(prod.nombre)}</h4>
            <p class="text-muted small product-desc-clamp">${escHtml(prod.descripcion || 'Producto disponible en catálogo.')}</p>
            ${scarcityHtml}
          </div>
          <div class="product-footer">
            ${precioBloqueHtml}
            ${botonAccion}
          </div>
        </div>
      </div>
    </div>
  `;
}

function hidratarImagenesProductos(container) {
  if (!container) return;
  $$('[data-prod-img-wrap]', container).forEach(wrap => {
    const prodId = wrap.getAttribute('data-prod-img-wrap');
    const prod = catalogoProductos.find(p => String(p.id) === String(prodId));
    const url = prod ? safeImgUrl(prod.imagen_url, '') : '';
    if (!url) return;

    const placeholder = wrap.querySelector('.product-img-placeholder');
    const img = document.createElement('img');
    img.alt = String(prod?.nombre || 'Producto');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onload = () => {
      if (placeholder) placeholder.classList.add('d-none');
    };
    img.onerror = () => {
      img.remove();
      if (placeholder) placeholder.classList.remove('d-none');
    };
    if (placeholder) placeholder.classList.add('d-none');
    img.src = url;
    wrap.appendChild(img);
  });
}

function renderCatalogo() {
  const container = $('#catalogSectionsContainer');
  if (!container) return;

  const plantilla = window.plantillaActual || PLANTILLAS_GIRO.general;
  const q = textoBusquedaCatalogo.trim().toLowerCase();

  const filtrados = catalogoProductos.filter(prod => {
    if (categoriaActiva !== 'Todos') {
      const catProd = String(prod.categoria || '').trim().toLowerCase();
      if (catProd !== categoriaActiva.toLowerCase()) return false;
    }
    if (!q) return true;
    const hay = `${prod.nombre || ''} ${prod.descripcion || ''} ${prod.categoria || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (!catalogoProductos.length) {
    container.innerHTML = '<div class="text-center text-muted py-5"><p class="mb-0">No hay productos registrados en este catálogo.</p></div>';
    return;
  }

  if (!filtrados.length) {
    container.innerHTML = '<div class="text-center text-muted py-5"><p class="mb-0">No encontramos productos en esta categoría o búsqueda.</p></div>';
    return;
  }

  if (categoriaActiva === 'Todos') {
    const grupos = [];
    const categoriasOrden = obtenerCategoriasCatalogo(filtrados, plantilla);
    categoriasOrden.forEach(cat => {
      const items = filtrados.filter(p => String(p.categoria || '').trim().toLowerCase() === cat.toLowerCase());
      if (items.length) {
        grupos.push({ categoria: cat, items });
      }
    });

    const sinCategoria = filtrados.filter(p => !String(p.categoria || '').trim());
    if (sinCategoria.length) {
      grupos.push({ categoria: 'Otros Productos', items: sinCategoria });
    }

    container.innerHTML = grupos.map(g => `
      <div class="category-section">
        <div class="category-header">
          <h3 class="h3 fw-bold mb-1" style="color: var(--verde-bosque);">${escHtml(obtenerEtiquetaCategoria(g.categoria, plantilla))}</h3>
        </div>
        <div class="row g-4 mb-5">
          ${g.items.map(p => crearTarjetaProductoHtml(p, plantilla)).join('')}
        </div>
      </div>
    `).join('');
  } else {
    container.innerHTML = `
      <div class="category-section">
        <div class="category-header">
          <h3 class="h3 fw-bold mb-1" style="color: var(--verde-bosque);">${escHtml(obtenerEtiquetaCategoria(categoriaActiva, plantilla))}</h3>
        </div>
        <div class="row g-4 mb-5">
          ${filtrados.map(p => crearTarjetaProductoHtml(p, plantilla)).join('')}
        </div>
      </div>
    `;
  }

  hidratarImagenesProductos(container);

  $$('.btn-add-cart', container).forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const prodObj = catalogoProductos.find(p => String(p.id) === String(btn.dataset.id));
      if (prodObj) {
        addToCart({
          id: String(prodObj.id),
          name: prodObj.nombre,
          price: Number(prodObj.precio),
          img: safeImgUrl(prodObj.imagen_url, ''),
          stock: obtenerStockProducto(prodObj)
        });
      } else {
        addToCart({
          id: btn.dataset.id,
          name: btn.dataset.name,
          price: parseFloat(btn.dataset.price),
          img: safeImgUrl(btn.dataset.img, ''),
          stock: Math.max(0, Math.floor(Number(btn.dataset.stock || 0)))
        });
      }
    });
  });

  $$('[data-quickview-id] .product-card-clickable', container).forEach(el => {
    el.addEventListener('click', () => {
      const card = el.closest('[data-quickview-id]');
      if (card) abrirVistaRapidaProducto(card.getAttribute('data-quickview-id'));
    });
  });
}

let qvProductoActual = null;
let qvCantidadActual = 1;

function abrirVistaRapidaProducto(prodId) {
  const prod = catalogoProductos.find(p => String(p.id) === String(prodId));
  if (!prod) return;
  const modalEl = $('#productDetailModal');
  if (!modalEl) return;

  qvProductoActual = prod;
  qvCantidadActual = 1;

  const plantilla = window.plantillaActual || PLANTILLAS_GIRO.general;
  const stockReal = obtenerStockProducto(prod);
  const agotado = stockReal <= 0;
  const imgUrl = safeImgUrl(prod.imagen_url, '');

  const imgBox = $('#qvImgBox');
  if (imgBox) {
    imgBox.innerHTML = crearPlaceholderProductoHtml(prod, plantilla);
    if (imgUrl) {
      const img = document.createElement('img');
      img.alt = String(prod.nombre || 'Producto');
      img.onload = () => {
        const ph = imgBox.querySelector('.product-img-placeholder');
        if (ph) ph.classList.add('d-none');
      };
      img.onerror = () => img.remove();
      img.src = imgUrl;
      imgBox.appendChild(img);
    }
  }

  if ($('#qvCategoria')) $('#qvCategoria').textContent = prod.categoria || 'General';

  const badgeEl = $('#qvEtiqueta');
  const etCfg = ETIQUETAS_PROMO_MAP[String(prod.etiqueta_destacada || '').trim().toLowerCase()];
  if (badgeEl) {
    if (etCfg) {
      badgeEl.className = `badge rounded-pill text-white ${etCfg.cls.replace('promo-', 'bg-')}`;
      badgeEl.style.backgroundColor = 'var(--dorado-pan)';
      badgeEl.textContent = etCfg.text;
      badgeEl.classList.remove('d-none');
    } else {
      badgeEl.classList.add('d-none');
    }
  }

  const presEl = $('#qvPresentacion');
  if (presEl) {
    if (prod.presentacion) {
      presEl.textContent = prod.presentacion;
      presEl.classList.remove('d-none');
    } else {
      presEl.classList.add('d-none');
    }
  }

  if ($('#qvNombre')) $('#qvNombre').textContent = prod.nombre || '';
  if ($('#qvPrecio')) $('#qvPrecio').textContent = formatPrice(prod.precio);

  const pctDesc = calcularAhorroPorcentaje(prod.precio, prod.precio_anterior);
  const oldEl = $('#qvPrecioAnterior');
  const descEl = $('#qvDescuento');
  if (oldEl && descEl) {
    if (pctDesc > 0) {
      oldEl.textContent = formatPrice(prod.precio_anterior);
      descEl.textContent = `-${pctDesc}% OFF`;
      oldEl.classList.remove('d-none');
      descEl.classList.remove('d-none');
    } else {
      oldEl.classList.add('d-none');
      descEl.classList.add('d-none');
    }
  }

  if ($('#qvDescripcion')) {
    $('#qvDescripcion').textContent = prod.descripcion || 'Disponible para entrega a domicilio o recojo en tienda.';
  }

  const stockBadge = $('#qvStockBadge');
  if (stockBadge) {
    if (agotado) {
      stockBadge.innerHTML = '<span class="badge text-bg-danger"><i class="bi bi-x-circle me-1"></i>Temporalmente agotado</span>';
    } else if (stockReal <= 5) {
      stockBadge.innerHTML = `<span class="product-scarcity"><i class="bi bi-fire"></i> ¡Quedan solo ${stockReal} unidades disponibles!</span>`;
    } else {
      stockBadge.innerHTML = `<span class="badge text-bg-success-subtle text-success border border-success-subtle"><i class="bi bi-check-circle me-1"></i>Disponible (${stockReal} u.)</span>`;
    }
  }

  if ($('#qvQtyVal')) $('#qvQtyVal').textContent = String(qvCantidadActual);
  if ($('#qvQtyWrap')) $('#qvQtyWrap').classList.toggle('d-none', agotado);

  const btnAdd = $('#qvBtnAddCart');
  if (btnAdd) {
    btnAdd.disabled = agotado;
    btnAdd.innerHTML = agotado
      ? '<i class="bi bi-x-circle me-1"></i> Producto agotado'
      : '<i class="bi bi-cart-plus me-1"></i> Agregar al carrito';
  }

  bootstrap.Modal.getOrCreateInstance(modalEl).show();
}

function sincronizarCarritoConCatalogo(notificar = true) {
  if (!catalogoCargado || !Array.isArray(cart)) {
    return { changed: false, removedCount: 0, adjustedCount: 0, emptyAfterSync: !cart.length };
  }

  const mapaProductos = new Map(catalogoProductos.map(p => [String(p.id), p]));
  const nuevoCarrito = [];
  const removidos = [];
  const ajustados = [];
  let changed = false;

  cart.forEach(item => {
    if (!item || !item.id) {
      changed = true;
      return;
    }
    const prod = mapaProductos.get(String(item.id));
    if (!prod) {
      removidos.push(item.name || 'Producto');
      changed = true;
      return;
    }

    const stockReal = obtenerStockProducto(prod);
    if (stockReal <= 0) {
      removidos.push(prod.nombre || item.name || 'Producto');
      changed = true;
      return;
    }

    const qtyOriginal = Math.max(1, Math.floor(Number(item.qty || 1)));
    let qtyFinal = qtyOriginal;
    if (qtyFinal > stockReal) {
      qtyFinal = stockReal;
      ajustados.push({ name: prod.nombre || item.name, stock: stockReal });
      changed = true;
    }

    const precioReal = Number(prod.precio);
    const imgReal = safeImgUrl(prod.imagen_url, '');
    if (
      item.name !== prod.nombre ||
      Number(item.price) !== precioReal ||
      Number(item.stock) !== stockReal ||
      item.img !== imgReal ||
      qtyFinal !== item.qty
    ) {
      changed = true;
    }

    nuevoCarrito.push({
      id: String(prod.id),
      name: prod.nombre,
      price: precioReal,
      img: imgReal,
      stock: stockReal,
      qty: qtyFinal
    });
  });

  if (changed) {
    cart = nuevoCarrito;
    saveCart();
    renderCart();
    updateCartCount();
  }

  if (notificar) {
    if (removidos.length) {
      showToast(`Se retiraron productos agotados de tu carrito: ${removidos.join(', ')}`, 'warning');
    }
    if (ajustados.length) {
      showToast(`Cantidad ajustada por stock disponible: ${ajustados.map(a => `${a.name} (máx. ${a.stock})`).join(', ')}`, 'warning');
    }
  }

  return {
    changed,
    removedCount: removidos.length,
    adjustedCount: ajustados.length,
    emptyAfterSync: cart.length === 0
  };
}

async function loadProducts(options = {}) {
  const { silent = false, syncCart = true, notifyCartChanges = true } = options;
  if (!supabaseClient || !window.negocioActual) return false;

  let productos = null;
  let error = null;

  const rpcRes = await supabaseClient.rpc('obtener_catalogo_publico', {
    p_negocio_id: window.negocioActual.id
  });

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    productos = rpcRes.data;
  } else {
    const tblRes = await supabaseClient
      .from('productos')
      .select('*')
      .eq('activo', true)
      .eq('negocio_id', window.negocioActual.id);
    productos = tblRes.data;
    error = tblRes.error;
  }

  if (error) {
    console.error("Error al cargar productos del negocio:", error);
    if (!silent) showToast('Error cargando el catálogo', 'danger');
    return false;
  }

  catalogoProductos = productos || [];
  catalogoCargado = true;
  if (syncCart) {
    sincronizarCarritoConCatalogo(notifyCartChanges);
  }
  const plantilla = window.plantillaActual || obtenerPlantillaGiro(window.negocioActual.tipo_negocio);
  const categoriasCombinadas = obtenerCategoriasCatalogo(catalogoProductos, plantilla);

  renderCategoryPills(categoriasCombinadas, plantilla);
  renderCatalogo();
  return true;
}

// 2. NOTIFICACIONES (TOASTS)
function showToast(message, type = 'success') {
  const container = $('#toastContainer');
  if (!container) return;
  const bg = { success: 'text-bg-success', warning: 'text-bg-warning', danger: 'text-bg-danger' }[type] || 'text-bg-success';

  const toastEl = document.createElement('div');
  toastEl.id = `toast-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  toastEl.className = `toast align-items-center ${bg} border-0`;
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.setAttribute('aria-atomic', 'true');

  const flex = document.createElement('div');
  flex.className = 'd-flex';

  const body = document.createElement('div');
  body.className = 'toast-body';
  body.textContent = String(message ?? '');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = type === 'warning'
    ? 'btn-close me-2 m-auto'
    : 'btn-close btn-close-white me-2 m-auto';
  closeBtn.setAttribute('data-bs-dismiss', 'toast');
  closeBtn.setAttribute('aria-label', 'Cerrar');

  flex.appendChild(body);
  flex.appendChild(closeBtn);
  toastEl.appendChild(flex);
  container.appendChild(toastEl);

  toastEl.addEventListener('hidden.bs.toast', () => {
    toastEl.remove();
  }, { once: true });

  new bootstrap.Toast(toastEl, { delay: 2600 }).show();
}

// 3. LÓGICA DEL CARRITO
function addToCart(product, cantidadExtra = 1) {
  const cant = Math.max(1, Math.floor(Number(cantidadExtra) || 1));
  const prodObj = catalogoProductos.find(p => String(p.id) === String(product.id));
  const stockDisponible = prodObj ? obtenerStockProducto(prodObj) : obtenerStockProducto(product);
  const nombreProducto = String((prodObj ? prodObj.nombre : product.name) ?? '');

  if (stockDisponible <= 0) {
    showToast(`${nombreProducto} está agotado`, 'warning');
    return;
  }

  const existing = cart.find((i) => String(i.id) === String(product.id));
  const nuevaCantidad = (existing ? Number(existing.qty || 0) : 0) + cant;
  if (nuevaCantidad > stockDisponible) {
    if (existing && Number(existing.qty) > stockDisponible) {
      existing.qty = stockDisponible;
      existing.stock = stockDisponible;
      saveCart(); renderCart(); updateCartCount();
    }
    showToast(`Stock máximo disponible para ${nombreProducto}: ${stockDisponible} u.`, 'warning');
    return;
  }

  if (existing) {
    existing.qty = nuevaCantidad;
    existing.stock = stockDisponible;
    if (prodObj) {
      existing.name = prodObj.nombre;
      existing.price = Number(prodObj.precio);
    }
  } else {
    cart.push({
      ...product,
      id: String(product.id),
      name: prodObj ? prodObj.nombre : product.name,
      price: Number(prodObj ? prodObj.precio : product.price),
      stock: stockDisponible,
      qty: cant
    });
  }
  saveCart(); renderCart(); updateCartCount();
  showToast(cant > 1 ? `${cant}× ${nombreProducto} agregado` : `${nombreProducto} agregado`);
}

function updateQty(id, delta) {
  const item = cart.find((i) => String(i.id) === String(id));
  if (!item) return;

  if (delta > 0) {
    const stockDisponible = obtenerStockDisponiblePorId(id);
    if (stockDisponible <= 0) {
      cart = cart.filter((i) => String(i.id) !== String(id));
      saveCart(); renderCart(); updateCartCount();
      showToast(`${item.name} ya no tiene stock disponible`, 'warning');
      return;
    }
    if (Number(item.qty || 0) + delta > stockDisponible) {
      if (Number(item.qty || 0) > stockDisponible) {
        item.qty = stockDisponible;
      }
      item.stock = stockDisponible;
      saveCart(); renderCart(); updateCartCount();
      showToast(`Solo hay ${stockDisponible} u. disponibles de ${item.name}`, 'warning');
      return;
    }
    item.stock = stockDisponible;
  }

  item.qty += delta;
  if (item.qty <= 0) cart = cart.filter((i) => String(i.id) !== String(id));
  saveCart(); renderCart(); updateCartCount();
}

function removeItem(id) { cart = cart.filter((i) => i.id !== id); saveCart(); renderCart(); updateCartCount(); }

function clearCart() {
  if (!cart.length) return;
  if (!confirm('¿Vaciar el carrito completo?')) return;
  cart = []; saveCart(); renderCart(); updateCartCount(); showToast('Carrito vaciado', 'info');
}

function getCartTotal() { return cart.reduce((sum, i) => sum + i.price * i.qty, 0); }

function updateCartCount() {
  const totalQty = cart.reduce((sum, i) => sum + i.qty, 0);
  const badge = $('#cartCount');
  if (badge) { badge.textContent = totalQty; badge.style.display = totalQty > 0 ? 'flex' : 'none'; }
}

function renderCart() {
  const container = $('#cartItems'), empty = $('#cartEmpty'), footer = $('#cartFooter');
  if (!container) return;
  if (!cart.length) { container.innerHTML = ''; empty.style.display = 'block'; footer.style.display = 'none'; return; }
  empty.style.display = 'none'; footer.style.display = 'block';
  const svgThumb = obtenerSvgPlaceholderProducto(22);
  container.innerHTML = cart.map((item, idx) => {
    const stockDisponible = obtenerStockDisponiblePorId(item.id);
    const maxAlcanzado = Number.isFinite(stockDisponible) && Number(item.qty || 0) >= stockDisponible;
    const stockLabel = Number.isFinite(stockDisponible)
      ? `<div class="small ${stockDisponible <= 0 ? 'text-danger fw-semibold' : 'text-muted'}">${stockDisponible <= 0 ? 'Agotado' : `Stock disp.: ${escHtml(stockDisponible)}`}</div>`
      : '';
    return `
    <div class="cart-item">
      <div class="cart-item-thumb-wrap" data-cart-thumb-idx="${idx}">
        <div class="cart-item-placeholder">${svgThumb}</div>
      </div>
      <div class="cart-item-info">
        <div class="cart-item-name">${escHtml(item.name)}</div>
        <div class="cart-item-price">${formatPrice(item.price)}</div>
        ${stockLabel}
        <div class="qty-control">
          <button class="qty-btn" data-action="dec" data-id="${escHtml(item.id)}">−</button>
          <span class="qty-value">${escHtml(item.qty)}</span>
          <button class="qty-btn" data-action="inc" data-id="${escHtml(item.id)}" ${maxAlcanzado ? 'disabled aria-disabled="true"' : ''}>+</button>
          <button class="btn-remove-item ms-auto" data-action="remove" data-id="${escHtml(item.id)}"><i class="bi bi-trash"></i></button>
        </div>
      </div>
      <div class="fw-bold" style="color: var(--verde-bosque);">${formatPrice(item.price * item.qty)}</div>
    </div>
  `;
  }).join('');
  $$('[data-cart-thumb-idx]', container).forEach(wrap => {
    const idx = Number(wrap.getAttribute('data-cart-thumb-idx'));
    const item = cart[idx];
    const url = item ? safeImgUrl(item.img, '') : '';
    if (!url) return;
    const ph = wrap.querySelector('.cart-item-placeholder');
    const img = document.createElement('img');
    img.className = 'cart-item-img';
    img.alt = String(item.name || 'Producto');
    img.onload = () => { if (ph) ph.classList.add('d-none'); };
    img.onerror = () => { img.remove(); if (ph) ph.classList.remove('d-none'); };
    if (ph) ph.classList.add('d-none');
    img.src = url;
    wrap.appendChild(img);
  });
  $('#cartSubtotal').textContent = formatPrice(getCartTotal());
  $$('.qty-btn', container).forEach((btn) => btn.addEventListener('click', () => updateQty(btn.dataset.id, btn.dataset.action === 'inc' ? 1 : -1)));
  $$('.btn-remove-item', container).forEach((btn) => btn.addEventListener('click', () => removeItem(btn.dataset.id)));
}

// 4. CHECKOUT
function renderCheckoutSummary() {
  const container = $('#checkoutSummary');
  if (!container) return;

  const fragment = document.createDocumentFragment();
  cart.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'checkout-item-row';

    const label = document.createElement('span');
    label.textContent = `${Number(item.qty || 0)}× ${String(item.name ?? '')}`;

    const subtotal = document.createElement('strong');
    subtotal.textContent = formatPrice(Number(item.price || 0) * Number(item.qty || 0));

    row.appendChild(label);
    row.appendChild(subtotal);
    fragment.appendChild(row);
  });

  const totalRow = document.createElement('div');
  totalRow.className = 'checkout-item-row mt-2';
  totalRow.style.fontSize = '1.05rem';

  const totalLabel = document.createElement('strong');
  totalLabel.textContent = 'TOTAL';

  const totalValue = document.createElement('strong');
  totalValue.style.color = 'var(--dorado-pan)';
  totalValue.textContent = formatPrice(getCartTotal());

  totalRow.appendChild(totalLabel);
  totalRow.appendChild(totalValue);
  fragment.appendChild(totalRow);

  container.textContent = '';
  container.appendChild(fragment);
}

function sanitizarTextoPlanoWa(texto, maxLen = 100) {
  return String(texto || '')
    .replace(/[\r\n\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function esUrlHttpsSegura(url) {
  const s = String(url || '').trim();
  if (!s || s.length > 500 || !/^https:\/\/[^\s]+$/i.test(s)) return false;
  try {
    return new URL(s).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function obtenerDisponibilidadPagosDigitales(datos) {
  if (!datos || typeof datos !== 'object') {
    return { yape: false, plin: false, bcp: false, bbva: false };
  }
  const yapeNum = String(datos.yape_numero || '').trim();
  const yapeQr = String(datos.yape_qr_url || '').trim();
  const plinNum = String(datos.plin_numero || '').trim();
  const bcpCta = String(datos.bcp_cuenta || '').trim();
  const bcpCci = String(datos.bcp_cci || '').trim();
  const bbvaCta = String(datos.bbva_cuenta || '').trim();
  const bbvaCci = String(datos.bbva_cci || '').trim();

  return {
    yape: Boolean(yapeNum || esUrlHttpsSegura(yapeQr)),
    plin: Boolean(plinNum),
    bcp: Boolean(bcpCta || bcpCci),
    bbva: Boolean(bbvaCta || bbvaCci)
  };
}

function esMetodoDisponibleCheckout(method) {
  if (!method) return false;
  if (method === 'contraentrega') return true;
  if (!METODOS_PAGO_DIGITALES.includes(method)) return false;
  if (estadoPagosActual !== 'listo') return false;
  const disp = obtenerDisponibilidadPagosDigitales(datosPagosActual);
  return Boolean(disp[method]);
}

function obtenerOCrearBannerEstadoPagos() {
  let banner = $('#paymentStatusBanner');
  if (banner) return banner;

  const firstOpt = $('.payment-option');
  const row = firstOpt && firstOpt.closest ? firstOpt.closest('.row') : null;
  if (!row || !row.parentNode) return null;

  banner = document.createElement('div');
  banner.id = 'paymentStatusBanner';
  banner.className = 'mb-3 d-none';
  row.parentNode.insertBefore(banner, row);
  return banner;
}

function actualizarOpcionesPagoUI() {
  const disp = estadoPagosActual === 'listo'
    ? obtenerDisponibilidadPagosDigitales(datosPagosActual)
    : { yape: false, plin: false, bcp: false, bbva: false };
  const hayDigitales = Object.values(disp).some(Boolean);

  $$('.payment-option').forEach(opt => {
    const pay = opt.dataset.pay;
    const col = (opt.closest && opt.closest('.col-md-6, .col-md-12')) || opt;
    if (pay === 'contraentrega') {
      col.classList.remove('d-none');
      return;
    }
    const visible = estadoPagosActual === 'listo' && Boolean(disp[pay]);
    col.classList.toggle('d-none', !visible);
  });

  if (selectedPayment && !esMetodoDisponibleCheckout(selectedPayment)) {
    selectedPayment = null;
    $$('.payment-option').forEach(o => o.classList.remove('selected'));
    renderPaymentPanel(null);
  } else if (selectedPayment) {
    renderPaymentPanel(selectedPayment);
  }

  const banner = obtenerOCrearBannerEstadoPagos();
  if (!banner) return;
  banner.textContent = '';

  if (estadoPagosActual === 'cargando') {
    banner.className = 'alert alert-light border d-flex align-items-center gap-2 small mb-3';
    const sp = document.createElement('span');
    sp.className = 'spinner-border spinner-border-sm text-secondary';
    sp.setAttribute('role', 'status');
    sp.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.textContent = 'Cargando métodos de pago digitales...';
    banner.appendChild(sp);
    banner.appendChild(txt);
    return;
  }

  if (estadoPagosActual === 'error') {
    banner.className = 'alert alert-warning small mb-3';
    banner.setAttribute('role', 'alert');
    const msg = document.createElement('div');
    msg.textContent = 'No pudimos cargar los datos de pago. Revisa tu conexión.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btnReintentarPagos';
    btn.className = 'btn btn-sm btn-outline-dark mt-2';
    btn.textContent = 'Reintentar';
    btn.addEventListener('click', () => {
      cargarMetodosPagoCheckout(true);
    });
    banner.appendChild(msg);
    banner.appendChild(btn);
    return;
  }

  if (estadoPagosActual === 'listo' && !hayDigitales) {
    banner.className = 'alert alert-secondary small mb-3';
    banner.textContent = 'Esta tienda no tiene métodos de pago digitales configurados. Elige Contra entrega o coordina por WhatsApp.';
    return;
  }

  banner.className = 'mb-3 d-none';
}

async function cargarMetodosPagoCheckout(forzar = false) {
  const negocioId = (window.negocioActual && window.negocioActual.id)
    ? String(window.negocioActual.id)
    : null;

  if (!negocioId || !supabaseClient) {
    estadoPagosActual = 'error';
    datosPagosActual = null;
    actualizarOpcionesPagoUI();
    return;
  }

  if (pagosNegocioCacheOwnerId && String(pagosNegocioCacheOwnerId) !== negocioId) {
    pagosNegocioCache.clear();
    pagosCargaPromesaActual = null;
    pagosCargaSeq++;
  }
  pagosNegocioCacheOwnerId = negocioId;

  if (!forzar && pagosNegocioCache.has(negocioId)) {
    datosPagosActual = pagosNegocioCache.get(negocioId);
    estadoPagosActual = 'listo';
    actualizarOpcionesPagoUI();
    return;
  }

  if (pagosCargaPromesaActual && !forzar) {
    return pagosCargaPromesaActual;
  }

  const seq = ++pagosCargaSeq;
  estadoPagosActual = 'cargando';
  datosPagosActual = null;
  actualizarOpcionesPagoUI();

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timeoutId = null;
  let rpcResuelta = false;
  const sentinelTimeout = { __timeout: true };

  let rpcBuilder = supabaseClient.rpc('obtener_metodos_pago', { p_negocio_id: negocioId });
  if (controller && typeof rpcBuilder.abortSignal === 'function') {
    rpcBuilder = rpcBuilder.abortSignal(controller.signal);
  }
  const rpcPromise = Promise.resolve(rpcBuilder);
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => {
      if (rpcResuelta || seq !== pagosCargaSeq) return;
      resolve(sentinelTimeout);
      if (controller) controller.abort();
    }, TIMEOUT_PAGOS_MS);
  });

  const tarea = (async () => {
    try {
      const resultado = await Promise.race([rpcPromise, timeoutPromise]);
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (seq !== pagosCargaSeq || String(window.negocioActual?.id || '') !== negocioId) {
        return;
      }

      if (resultado && resultado.__timeout) {
        rpcPromise.catch(() => {});
        rpcResuelta = true;
        console.error('Tiempo de espera agotado (10 s) al cargar métodos de pago.');
        estadoPagosActual = 'error';
        datosPagosActual = null;
        actualizarOpcionesPagoUI();
        return;
      }

      rpcResuelta = true;
      const { data, error } = resultado || {};
      if (error) {
        console.error('Error en RPC obtener_metodos_pago:', error);
        estadoPagosActual = 'error';
        datosPagosActual = null;
        actualizarOpcionesPagoUI();
        return;
      }

      const normalizados = (data && typeof data === 'object') ? data : {};
      pagosNegocioCache.set(negocioId, normalizados);
      datosPagosActual = normalizados;
      estadoPagosActual = 'listo';
      actualizarOpcionesPagoUI();
    } catch (err) {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      rpcResuelta = true;
      if (seq !== pagosCargaSeq || String(window.negocioActual?.id || '') !== negocioId) {
        return;
      }
      console.error('Excepción cargando métodos de pago:', err);
      estadoPagosActual = 'error';
      datosPagosActual = null;
      actualizarOpcionesPagoUI();
    } finally {
      if (pagosCargaPromesaActual === tarea) {
        pagosCargaPromesaActual = null;
      }
    }
  })();

  pagosCargaPromesaActual = tarea;
  return tarea;
}

function agregarLineaDatoPago(parent, etiqueta, valor) {
  const lbl = document.createElement('div');
  lbl.className = 'small text-muted';
  lbl.textContent = etiqueta;
  const val = document.createElement('div');
  val.className = 'fw-bold mb-2';
  val.textContent = valor;
  parent.appendChild(lbl);
  parent.appendChild(val);
}

function renderPaymentPanel(method) {
  const panel = $('#paymentPanel');
  const compSection = $('#comprobanteSection');
  if (!panel) return;

  panel.textContent = '';

  if (!method || !esMetodoDisponibleCheckout(method)) {
    panel.style.display = 'none';
    if (compSection) compSection.style.display = 'none';
    resetComprobante();
    return;
  }

  const detail = document.createElement('div');
  detail.className = 'payment-detail';
  const datos = datosPagosActual || {};
  const titular = String(datos.titular || '').trim();

  const titulo = document.createElement('h6');
  titulo.className = 'fw-bold mb-2';

  if (method === 'yape') {
    titulo.textContent = 'Pago con Yape';
    detail.appendChild(titulo);

    const qrUrl = String(datos.yape_qr_url || '').trim();
    if (esUrlHttpsSegura(qrUrl)) {
      const qrBox = document.createElement('div');
      qrBox.className = 'qr-box mb-2';
      const qrImg = document.createElement('img');
      qrImg.alt = titular ? `Código QR de Yape a nombre de ${titular}` : 'Código QR de pago Yape';
      qrImg.addEventListener('error', () => {
        qrBox.remove();
      });
      qrImg.src = qrUrl;
      qrBox.appendChild(qrImg);
      detail.appendChild(qrBox);
    }

    const box = document.createElement('div');
    box.className = 'bg-white p-3 rounded';
    if (datos.yape_numero) {
      agregarLineaDatoPago(box, 'Número', formatPhone(String(datos.yape_numero).trim()));
    }
    if (titular) {
      const titEl = document.createElement('div');
      titEl.className = 'small';
      titEl.textContent = `A nombre de ${titular}`;
      box.appendChild(titEl);
    }
    detail.appendChild(box);
  } else if (method === 'plin') {
    titulo.textContent = 'Pago con Plin';
    detail.appendChild(titulo);

    const box = document.createElement('div');
    box.className = 'bg-white p-3 rounded';
    if (datos.plin_numero) {
      agregarLineaDatoPago(box, 'Número', formatPhone(String(datos.plin_numero).trim()));
    }
    if (titular) {
      const titEl = document.createElement('div');
      titEl.className = 'small';
      titEl.textContent = `A nombre de ${titular}`;
      box.appendChild(titEl);
    }
    detail.appendChild(box);
  } else if (method === 'bcp' || method === 'bbva') {
    titulo.textContent = method === 'bcp' ? 'Transferencia BCP' : 'Transferencia BBVA Continental';
    detail.appendChild(titulo);

    const box = document.createElement('div');
    box.className = 'bg-white p-3 rounded';
    const cuenta = method === 'bcp' ? datos.bcp_cuenta : datos.bbva_cuenta;
    const cci = method === 'bcp' ? datos.bcp_cci : datos.bbva_cci;
    if (cuenta) {
      agregarLineaDatoPago(box, 'Cuenta', String(cuenta).trim());
    }
    if (cci) {
      agregarLineaDatoPago(box, 'CCI', String(cci).trim());
    }
    if (titular) {
      const titEl = document.createElement('div');
      titEl.className = 'small';
      titEl.textContent = `A nombre de ${titular}`;
      box.appendChild(titEl);
    }
    detail.appendChild(box);
  } else {
    titulo.textContent = 'Contra entrega';
    detail.appendChild(titulo);
    const nota = document.createElement('p');
    nota.className = 'mb-0 small';
    nota.textContent = 'Pagas en efectivo al recibir tu pedido.';
    detail.appendChild(nota);
  }

  panel.appendChild(detail);
  panel.style.display = 'block';

  const req = METODOS_PAGO_DIGITALES.includes(method);
  if (compSection) compSection.style.display = req ? 'block' : 'none';
  if (!req) resetComprobante();
}

// 5. COMPROBANTE
function limpiarComprobanteProcesado() {
  if (window.ImageCompressor && typeof window.ImageCompressor.revokePreview === 'function') {
    window.ImageCompressor.revokePreview(comprobanteProcesado);
  } else if (comprobanteProcesado && comprobanteProcesado.previewUrl) {
    try { URL.revokeObjectURL(comprobanteProcesado.previewUrl); } catch (_) {}
  }
  comprobanteProcesado = null;
}

async function procesarComprobanteSeguro(file) {
  if (!window.ImageCompressor || typeof window.ImageCompressor.compressToWebp !== 'function') {
    throw new Error('No se cargó el módulo de compresión de imágenes.');
  }
  return window.ImageCompressor.compressToWebp(file, {
    maxWidth: COMPROBANTE_MAX_WIDTH_PX,
    maxHeight: COMPROBANTE_MAX_HEIGHT_PX,
    targetMaxBytes: COMPROBANTE_TARGET_MAX_BYTES,
    maxInputBytes: COMPROBANTE_MAX_INPUT_BYTES
  });
}

async function handleComprobanteSelect(e) {
  const input = e?.target || $('#comprobanteInput');
  const file = input?.files?.[0];
  if (!file) return;

  const seq = ++comprobanteSeq;
  comprobanteFile = file;
  limpiarComprobanteProcesado();

  if ($('#comprobanteInfo')) {
    $('#comprobanteInfo').textContent = 'Optimizando comprobante a WebP...';
  }

  const tarea = procesarComprobanteSeguro(file);
  comprobanteProcesandoPromesa = tarea;

  try {
    const procesado = await tarea;
    if (seq !== comprobanteSeq) {
      if (window.ImageCompressor) window.ImageCompressor.revokePreview(procesado);
      return;
    }

    comprobanteProcesado = procesado;
    if ($('#comprobanteImg')) $('#comprobanteImg').src = procesado.previewUrl;
    if ($('#comprobanteLabel')) $('#comprobanteLabel').style.display = 'none';
    if ($('#comprobantePreview')) $('#comprobantePreview').style.display = 'block';
    if ($('#comprobanteInfo')) {
      const formatFn = window.ImageCompressor?.formatBytes || ((b) => `${(b / 1024).toFixed(1)} KB`);
      $('#comprobanteInfo').textContent = `${formatFn(procesado.originalBytes)} → ${formatFn(procesado.bytes)} (${procesado.ext.toUpperCase()})`;
    }
  } catch (err) {
    if (seq !== comprobanteSeq) return;
    resetComprobante();
    showToast(err?.message || 'Formato de imagen no válido. Usa JPG, PNG o WEBP.', 'warning');
  } finally {
    if (comprobanteProcesandoPromesa === tarea) {
      comprobanteProcesandoPromesa = null;
    }
  }
}

function resetComprobante() {
  comprobanteSeq++;
  comprobanteFile = null;
  comprobanteProcesandoPromesa = null;
  limpiarComprobanteProcesado();
  if ($('#comprobanteInput')) $('#comprobanteInput').value = '';
  if ($('#comprobanteImg')) $('#comprobanteImg').removeAttribute('src');
  if ($('#comprobanteInfo')) $('#comprobanteInfo').textContent = '';
  if ($('#comprobanteLabel')) $('#comprobanteLabel').style.display = 'block';
  if ($('#comprobantePreview')) $('#comprobantePreview').style.display = 'none';
}

// =============================================================================
// 6. CONFIRMAR PEDIDO (SOLO RPC registrar_pedido_seguro + CHECKOUT WHATSAPP)
// =============================================================================
const CHECKOUT_TIMEOUT_MS = 20000;
const REGEX_UUID_CHECKOUT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Estado del checkout: bloqueo síncrono anti doble clic + clave de idempotencia por intento
let checkoutEnCurso = false;
let checkoutPedidoConfirmado = false;
let checkoutIntento = null; // { huella, clave, comprobantePath }

function generarUuidV4() {
  if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (window.crypto && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(b);
  } else {
    for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  }
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Un intento = una clave. Se conserva mientras el contenido del pedido no cambie, así un
// reintento tras un corte de red devuelve el mismo pedido en vez de duplicarlo; si el
// cliente cambia carrito, datos o comprobante se genera una clave nueva.
function obtenerIntentoCheckout(huella) {
  if (!checkoutIntento || checkoutIntento.huella !== huella) {
    checkoutIntento = { huella, clave: generarUuidV4(), comprobantePath: null };
  }
  return checkoutIntento;
}

function prepararNuevoIntentoCheckout() {
  checkoutPedidoConfirmado = false;
  const btn = $('#btnConfirmOrder');
  if (btn && !checkoutEnCurso) btn.disabled = false;
  if ($('#checkoutFormView')) $('#checkoutFormView').classList.remove('d-none');
  if ($('#checkoutFooterForm')) $('#checkoutFooterForm').classList.remove('d-none');
  if ($('#checkoutSuccessView')) $('#checkoutSuccessView').classList.add('d-none');
  if ($('#checkoutFooterSuccess')) $('#checkoutFooterSuccess').classList.add('d-none');
}

function mensajeErrorCheckout(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === 'P0001' && msg) return msg;
  if (code === 'PGRST202' || code === '42883') {
    return 'La tienda se está actualizando. Intenta de nuevo en unos minutos.';
  }
  if (code === '22P02') {
    return 'Hay datos inválidos en tu pedido. Revisa tu carrito e intenta nuevamente.';
  }
  if (!code && /fetch|network|timeout|abort|load failed/i.test(msg)) {
    return 'No hay conexión con el servidor. Revisa tu internet e intenta de nuevo; tu pedido no se duplicará.';
  }
  return 'No se pudo registrar el pedido. Intenta nuevamente.';
}

async function llamarRegistrarPedidoSeguro(params) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let builder = supabaseClient.rpc('registrar_pedido_seguro', params);
  if (controller && typeof builder.abortSignal === 'function') {
    builder = builder.abortSignal(controller.signal);
  }
  let timeoutId = null;
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => {
      if (controller) controller.abort();
      resolve({ data: null, error: { message: 'timeout al registrar el pedido' } });
    }, CHECKOUT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve(builder), timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function confirmOrder() {
  // Bloqueo síncrono: ningún await entre esta comprobación y la asignación (doble clic)
  if (checkoutEnCurso || checkoutPedidoConfirmado) return;

  const nombre = $('#cNombre').value.trim(), telefono = $('#cTelefono').value.trim();
  const tipo = $('#cTipoEntrega').value, direccion = $('#cDireccion').value.trim();
  if (!nombre || !telefono) return showToast('Completa nombre y teléfono', 'warning');
  if (tipo === 'Delivery' && !direccion) return showToast('Ingresa dirección', 'warning');
  if (!selectedPayment) return showToast('Selecciona un método de pago', 'warning');
  const pagoLabel = METODOS_PAGO_LABELS[selectedPayment];
  if (!pagoLabel || !esMetodoDisponibleCheckout(selectedPayment)) {
    actualizarOpcionesPagoUI();
    return showToast('El método de pago elegido no está disponible en esta tienda.', 'warning');
  }
  const esMetodoDigital = METODOS_PAGO_DIGITALES.includes(selectedPayment);
  if (esMetodoDigital && !comprobanteFile) return showToast('Adjunta la captura de tu pago', 'warning');
  if (!cart.length) return showToast('Tu carrito está vacío', 'warning');

  if (catalogoCargado) {
    const syncPreSubmit = sincronizarCarritoConCatalogo(true);
    if (syncPreSubmit.changed) {
      renderCheckoutSummary();
      if (!cart.length) {
        const m = bootstrap.Modal.getInstance($('#checkoutModal')); if (m) m.hide();
        return showToast('Tu carrito quedó vacío porque los productos están agotados.', 'warning');
      }
      return showToast('Actualizamos las cantidades de tu carrito según el stock disponible. Revisa y vuelve a confirmar.', 'warning');
    }
  }

  const itemInvalido = cart.find(i =>
    !REGEX_UUID_CHECKOUT.test(String(i.id || '')) ||
    !Number.isInteger(Number(i.qty)) || Number(i.qty) < 1 || Number(i.qty) > 100
  );
  if (itemInvalido) {
    return showToast('Hay productos o cantidades inválidas en tu carrito (cada cantidad debe ser de 1 a 100). Revísalo e intenta de nuevo.', 'warning');
  }

  if (!supabaseClient) return showToast('Error de conexión con el servidor. Intenta nuevamente.', 'danger');
  if (!window.negocioActual || !window.negocioActual.id) {
    return showToast('Error: No se ha identificado la tienda activa.', 'danger');
  }

  const telefonoLimpio = telefono.replace(/[\s\-()]/g, '').replace(/^\+?51(?=\d{9}$)/, '');
  const itemsRpcPayload = cart.map(i => ({ producto_id: String(i.id), cantidad: Number(i.qty) }));
  const huella = JSON.stringify([
    window.negocioActual.id, nombre, telefonoLimpio, tipo,
    tipo === 'Delivery' ? direccion : '', pagoLabel, itemsRpcPayload,
    comprobanteFile ? [comprobanteFile.name, comprobanteFile.size, comprobanteFile.lastModified] : null
  ]);
  const intento = obtenerIntentoCheckout(huella);

  checkoutEnCurso = true;
  const btn = $('#btnConfirmOrder'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = 'Procesando...';
  let pedidoRegistrado = false;

  try {
    if (comprobanteProcesandoPromesa) {
      await comprobanteProcesandoPromesa.catch(() => {});
    }

    if (esMetodoDigital && !comprobanteFile) {
      showToast('El comprobante seleccionado no es válido. Adjunta una imagen JPG, PNG o WEBP.', 'warning');
      return;
    }

    // Comprobante: se optimiza a WebP (< 150 KB) y se sube una sola vez por intento
    if (comprobanteFile && !intento.comprobantePath) {
      let archivoComprobante = comprobanteProcesado;
      if (!archivoComprobante || !archivoComprobante.blob) {
        try {
          archivoComprobante = await procesarComprobanteSeguro(comprobanteFile);
          limpiarComprobanteProcesado();
          comprobanteProcesado = archivoComprobante;
        } catch (compErr) {
          resetComprobante();
          showToast(compErr?.message || 'Formato de imagen no válido. Usa JPG, PNG o WEBP.', 'warning');
          return;
        }
      }

      const rutaNueva = `${window.negocioActual.id}/pedidos/${generarUuidV4()}.${archivoComprobante.ext}`;
      const { error: upErr } = await supabaseClient.storage
        .from('comprobantes')
        .upload(rutaNueva, archivoComprobante.blob, {
          upsert: false,
          contentType: archivoComprobante.mime,
          cacheControl: '3600'
        });
      if (upErr) {
        console.error('Error subiendo comprobante:', upErr);
        showToast('No se pudo subir el comprobante. Tu carrito sigue intacto.', 'danger');
        return;
      }
      intento.comprobantePath = rutaNueva;
    }
    const comprobantePath = intento.comprobantePath;

    // REGISTRO DEL PEDIDO: únicamente por RPC (precios y total los calcula el servidor)
    const { data: rpcPedido, error: rpcErr } = await llamarRegistrarPedidoSeguro({
      p_negocio_id: window.negocioActual.id,
      p_nombre: nombre,
      p_telefono: telefonoLimpio,
      p_tipo_entrega: tipo,
      p_direccion: tipo === 'Delivery' ? direccion : null,
      p_metodo_pago: pagoLabel,
      p_comprobante_url: comprobantePath,
      p_items: itemsRpcPayload,
      p_idempotency_key: intento.clave
    });

    if (rpcErr || !rpcPedido || !rpcPedido.numero_pedido) {
      console.error('Error registrando pedido:', rpcErr);
      // Sin WhatsApp y sin vaciar el carrito: el cliente puede corregir o reintentar
      showToast(mensajeErrorCheckout(rpcErr), 'danger');
      if (rpcErr && rpcErr.code === 'P0001' && /stock/i.test(String(rpcErr.message || ''))) {
        await loadProducts({ silent: true, syncCart: true, notifyCartChanges: false });
        renderCheckoutSummary();
      }
      return;
    }

    pedidoRegistrado = true;
    checkoutPedidoConfirmado = true;
    const numeroPedido = rpcPedido.numero_pedido;
    const totalServidor = Number(rpcPedido.total);
    const total = Number.isFinite(totalServidor) ? totalServidor : getCartTotal();
    const lineas = Array.isArray(rpcPedido.items) && rpcPedido.items.length
      ? rpcPedido.items.map(it => ({ qty: Number(it.cantidad), name: String(it.nombre || ''), subtotal: Number(it.subtotal) }))
      : cart.map(i => ({ qty: i.qty, name: i.name, subtotal: i.price * i.qty }));
    checkoutIntento = null;

    // Vaciar carrito inmediatamente tras confirmación en BD
    cart = []; saveCart(); renderCart(); updateCartCount(); resetComprobante();
    const o = bootstrap.Offcanvas.getInstance($('#cartOffcanvas')); if (o) o.hide();

    // Construir mensaje WhatsApp dinámico (sin secuestrar la ventana actual con window.location.href)
    const storeName = window.negocioActual.nombre || 'Tienda';
    const storeWa = String(window.negocioActual.whatsapp || '').replace(/\D/g, '');
    let waUrl = '';
    if (storeWa.length >= 6) {
      let msg = `🛒 *NUEVO PEDIDO #${numeroPedido} - ${storeName}*\n👤 ${nombre}\n📱 ${telefono}\n📍 ${tipo}\n`;
      if (tipo === 'Delivery') msg += `🏠 ${direccion}\n`;
      lineas.forEach(l => { msg += `• ${l.qty}× ${l.name} — ${formatPrice(l.subtotal)}\n`; });
      msg += `\n*TOTAL: ${formatPrice(total)}*`;
      if (esMetodoDigital) {
        const storeNamePlano = sanitizarTextoPlanoWa(storeName, 100) || 'Tienda';
        const titularPlano = sanitizarTextoPlanoWa(datosPagosActual && datosPagosActual.titular, 100);
        const lineaTitular = titularPlano ? ` a nombre de ${titularPlano} (${storeNamePlano})` : ` (${storeNamePlano})`;
        msg += `\nMétodo de pago: ${pagoLabel}${lineaTitular} — pendiente de verificación`;
        if (comprobantePath) {
          msg += `\n📎 Comprobante adjunto`;
        }
      } else {
        msg += `\nPago: ${pagoLabel}`;
      }
      waUrl = `https://wa.me/${storeWa}?text=${encodeURIComponent(msg)}`;
      try {
        window.open(waUrl, '_blank', 'noopener,noreferrer');
      } catch (_) {}
    }

    if ($('#checkoutFormView')) $('#checkoutFormView').classList.add('d-none');
    if ($('#checkoutFooterForm')) $('#checkoutFooterForm').classList.add('d-none');
    if ($('#checkoutSuccessView')) $('#checkoutSuccessView').classList.remove('d-none');
    if ($('#checkoutFooterSuccess')) $('#checkoutFooterSuccess').classList.remove('d-none');
    if ($('#checkoutSuccessMeta')) {
      $('#checkoutSuccessMeta').textContent = `Pedido #${numeroPedido} · ${tipo} · ${pagoLabel}`;
    }
    if ($('#checkoutSuccessResumen')) {
      $('#checkoutSuccessResumen').innerHTML =
        lineas.map(l => `<div class="d-flex justify-content-between small mb-1"><span>${l.qty}× ${escHtml(l.name)}</span><strong>${formatPrice(l.subtotal)}</strong></div>`).join('') +
        `<div class="border-top pt-2 mt-2 d-flex justify-content-between fw-bold" style="color: var(--verde-bosque);"><span>Total</span><span>${formatPrice(total)}</span></div>`;
    }
    const btnWaSuccess = $('#btnCheckoutSuccessWa');
    if (btnWaSuccess) {
      if (waUrl) {
        btnWaSuccess.href = waUrl;
        btnWaSuccess.classList.remove('d-none');
      } else {
        btnWaSuccess.removeAttribute('href');
        btnWaSuccess.classList.add('d-none');
      }
    }
    showToast(`Pedido #${numeroPedido} registrado correctamente ✅`);
  } catch (err) {
    console.error(err);
    showToast(mensajeErrorCheckout(err), 'danger');
  } finally {
    checkoutEnCurso = false;
    btn.innerHTML = orig;
    // Tras éxito queda deshabilitado (el pedido ya existe) hasta abrir un nuevo checkout
    btn.disabled = pedidoRegistrado;
    if (pedidoRegistrado) {
      loadProducts({ silent: true, syncCart: false, notifyCartChanges: false }).catch(() => {});
    }
  }
}

// =============================================================================
// 7. INICIALIZACIÓN DE LA APLICACIÓN
// =============================================================================
document.addEventListener('DOMContentLoaded', () => {
  // Inicializar inquilino por URL (?tienda=slug)
  initTenant();

  // --- LÓGICA DE LAS PESTAÑAS Y BUSCADOR DEL CATÁLOGO (DELEGACIÓN DINÁMICA) ---
  const categoryMenu = $('#category-menu');
  if (categoryMenu) {
    categoryMenu.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('.category-pill') : null;
      if (!btn || !btn.dataset.category) return;
      e.preventDefault();
      categoriaActiva = btn.dataset.category;
      $$('#category-menu .category-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderCatalogo();
    });
  }

  const catalogSearch = $('#catalogSearchInput');
  if (catalogSearch) {
    catalogSearch.addEventListener('input', (e) => {
      textoBusquedaCatalogo = e.target.value || '';
      renderCatalogo();
    });
  }

  if ($('#btnClearCart')) $('#btnClearCart').addEventListener('click', clearCart);
  if ($('#btnCheckout')) $('#btnCheckout').addEventListener('click', async () => {
    if (!cart.length) return;
    const btnChk = $('#btnCheckout');
    const origChkHtml = btnChk.innerHTML;
    btnChk.disabled = true;
    btnChk.innerHTML = '<span class="spinner-border spinner-border-sm me-1" role="status" aria-hidden="true"></span> Verificando stock...';
    try {
      const refrescadoOk = await loadProducts({ silent: true, syncCart: true, notifyCartChanges: true });
      if (!refrescadoOk && catalogoCargado) {
        sincronizarCarritoConCatalogo(true);
      }
    } finally {
      btnChk.disabled = false;
      btnChk.innerHTML = origChkHtml;
    }

    if (!cart.length) {
      showToast('Tu carrito quedó vacío porque los productos ya no tienen stock disponible.', 'warning');
      return;
    }

    renderCheckoutSummary(); selectedPayment = null; prepararNuevoIntentoCheckout();
    if ($('#cTipoEntrega') && $('#direccionGroup')) {
      $('#direccionGroup').style.display = $('#cTipoEntrega').value === 'Delivery' ? 'block' : 'none';
    }
    $$('.payment-option').forEach(el => el.classList.remove('selected'));
    renderPaymentPanel(null);
    cargarMetodosPagoCheckout(false);
    const offcanvas = bootstrap.Offcanvas.getInstance($('#cartOffcanvas')); if (offcanvas) offcanvas.hide();
    new bootstrap.Modal($('#checkoutModal')).show();
  });

  if ($('#qvQtyMinus')) $('#qvQtyMinus').addEventListener('click', () => {
    qvCantidadActual = Math.max(1, qvCantidadActual - 1);
    if ($('#qvQtyVal')) $('#qvQtyVal').textContent = String(qvCantidadActual);
  });
  if ($('#qvQtyPlus')) $('#qvQtyPlus').addEventListener('click', () => {
    const maxS = qvProductoActual ? Math.max(1, obtenerStockProducto(qvProductoActual)) : 99;
    qvCantidadActual = Math.min(maxS, qvCantidadActual + 1);
    if ($('#qvQtyVal')) $('#qvQtyVal').textContent = String(qvCantidadActual);
  });
  if ($('#qvBtnAddCart')) $('#qvBtnAddCart').addEventListener('click', () => {
    if (!qvProductoActual || obtenerStockProducto(qvProductoActual) <= 0) return;
    addToCart({
      id: String(qvProductoActual.id),
      name: qvProductoActual.nombre,
      price: Number(qvProductoActual.precio),
      img: safeImgUrl(qvProductoActual.imagen_url, ''),
      stock: obtenerStockProducto(qvProductoActual)
    }, qvCantidadActual);
    const qvModal = bootstrap.Modal.getInstance($('#productDetailModal'));
    if (qvModal) qvModal.hide();
  });
  if ($('#btnCheckoutSuccessTrack')) $('#btnCheckoutSuccessTrack').addEventListener('click', () => {
    const chkM = bootstrap.Modal.getInstance($('#checkoutModal'));
    if (chkM) chkM.hide();
    const trkM = $('#trackOrderModal');
    if (trkM) {
      const tel = $('#cTelefono') ? $('#cTelefono').value.trim() : '';
      if (tel && $('#trackPhoneInput')) $('#trackPhoneInput').value = tel;
      bootstrap.Modal.getOrCreateInstance(trkM).show();
      setTimeout(() => { if ($('#btnTrackOrder')) $('#btnTrackOrder').click(); }, 180);
    }
  });
  $$('.payment-option').forEach(opt => opt.addEventListener('click', () => {
    const pay = opt.dataset.pay;
    if (!esMetodoDisponibleCheckout(pay)) return;
    $$('.payment-option').forEach(o => o.classList.remove('selected'));
    opt.classList.add('selected'); selectedPayment = pay; renderPaymentPanel(selectedPayment);
  }));
  if ($('#cTipoEntrega')) $('#cTipoEntrega').addEventListener('change', (e) => { $('#direccionGroup').style.display = e.target.value === 'Delivery' ? 'block' : 'none'; });
  if ($('#btnConfirmOrder')) $('#btnConfirmOrder').addEventListener('click', confirmOrder);
  if ($('#comprobanteInput')) $('#comprobanteInput').addEventListener('change', handleComprobanteSelect);
  if ($('#btnRemoveComprobante')) $('#btnRemoveComprobante').addEventListener('click', resetComprobante);
});

// =============================================================================
// MODAL: MI PEDIDO (SEGUIMIENTO Y CONSULTA POR TELÉFONO)
// =============================================================================
(() => {
  const TRACK_PHONE_KEY = 'donRobertoTrackPhone_v1';
  let trackRefreshTimer = null;
  let lastSearchedPhone = '';

  function normalizePhone(raw) {
    return String(raw || '')
      .trim()
      .replace(/[\s\-()]/g, '')
      .replace(/^\+?51(?=\d{9}$)/, '');
  }

  function stopTrackRefresh() {
    if (trackRefreshTimer) {
      clearInterval(trackRefreshTimer);
      trackRefreshTimer = null;
    }
  }

  function startTrackRefresh() {
    stopTrackRefresh();
    trackRefreshTimer = setInterval(() => {
      const modalEl = $('#trackOrderModal');
      if (modalEl && modalEl.classList.contains('show') && lastSearchedPhone) {
        buscarMiPedido(true);
      } else {
        stopTrackRefresh();
      }
    }, 30000);
  }

  function getBadgeInfo(estado) {
    switch (estado) {
      case 'pendiente': return { label: 'Pendiente', cls: 'bg-warning text-dark' };
      case 'aceptado': return { label: 'Aceptado', cls: 'bg-primary text-white' };
      case 'en_camino': return { label: 'En camino', cls: 'bg-info text-dark' };
      case 'entregado': return { label: 'Entregado', cls: 'bg-success text-white' };
      case 'cancelado': return { label: 'Cancelado', cls: 'bg-danger text-white' };
      case 'pagado': return { label: 'Pagado', cls: 'bg-success text-white' };
      default: return { label: String(estado || ''), cls: 'bg-secondary text-white' };
    }
  }

  function getStatusMessage(pedido) {
    const estado = pedido.estado;
    if (estado === 'pendiente') {
      return 'Recibimos tu pedido. Esperando confirmación.';
    }
    if (estado === 'aceptado') {
      const aceptadoMs = pedido.aceptado_en ? new Date(pedido.aceptado_en).getTime() : NaN;
      const min = Number(pedido.tiempo_estimado_min || 0);
      if (!isNaN(aceptadoMs) && min > 0) {
        const llegadaMs = aceptadoMs + min * 60000;
        const restanteMin = Math.ceil((llegadaMs - Date.now()) / 60000);
        if (restanteMin > 0) {
          const horaEstimada = new Date(llegadaMs).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
          return `¡Tu pedido fue aceptado! Llegará en aprox. ${restanteMin} min (hora estimada: ${horaEstimada})`;
        }
      }
      return 'Tu pedido está por llegar';
    }
    if (estado === 'en_camino') return 'Tu pedido va en camino';
    if (estado === 'entregado') return 'Pedido entregado. ¡Gracias!';
    if (estado === 'cancelado') return 'Pedido cancelado';
    if (estado === 'pagado') return 'Pago confirmado. Estamos preparando tu pedido.';
    return '';
  }

  function renderOrderCard(pedido) {
    const card = document.createElement('div');
    card.className = 'card mb-3 shadow-sm border-0';
    card.style.backgroundColor = 'var(--crema-claro)';

    const body = document.createElement('div');
    body.className = 'card-body p-3';

    const topRow = document.createElement('div');
    topRow.className = 'd-flex justify-content-between align-items-center mb-1';

    const title = document.createElement('h6');
    title.className = 'fw-bold mb-0';
    title.style.color = 'var(--verde-bosque)';
    title.textContent = `Pedido #${pedido.numero_pedido}`;

    const badgeInfo = getBadgeInfo(pedido.estado);
    const badge = document.createElement('span');
    badge.className = `badge rounded-pill ${badgeInfo.cls}`;
    badge.textContent = badgeInfo.label;

    topRow.appendChild(title);
    topRow.appendChild(badge);

    const metaRow = document.createElement('div');
    metaRow.className = 'd-flex justify-content-between align-items-center small text-muted mb-2';

    const fechaSpan = document.createElement('span');
    fechaSpan.textContent = new Date(pedido.fecha).toLocaleString('es-PE', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    const totalStrong = document.createElement('strong');
    totalStrong.className = 'text-dark';
    totalStrong.textContent = `S/ ${Number(pedido.total || 0).toFixed(2)}`;

    metaRow.appendChild(fechaSpan);
    metaRow.appendChild(totalStrong);

    const msgP = document.createElement('p');
    msgP.className = 'small mb-0 p-2 rounded';
    msgP.style.backgroundColor = 'var(--crema-fondo)';
    msgP.textContent = getStatusMessage(pedido);

    body.appendChild(topRow);
    body.appendChild(metaRow);
    body.appendChild(msgP);

    if (pedido.estado === 'pendiente') {
      const actionsDiv = document.createElement('div');
      actionsDiv.className = 'mt-2 text-end';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-sm btn-outline-danger rounded-pill px-3';
      cancelBtn.textContent = 'Cancelar Pedido';
      cancelBtn.addEventListener('click', () => cancelarMiPedido(pedido.id, cancelBtn));

      actionsDiv.appendChild(cancelBtn);
      body.appendChild(actionsDiv);
    }

    card.appendChild(body);
    return card;
  }

  async function buscarMiPedido(silent = false) {
    const input = $('#trackPhoneInput');
    const container = $('#trackOrderResults');
    if (!input || !container) return;

    const telefonoNormalizado = normalizePhone(input.value);
    if (!telefonoNormalizado) {
      stopTrackRefresh();
      container.textContent = '';
      const alertEl = document.createElement('div');
      alertEl.className = 'alert alert-warning small mb-0';
      alertEl.textContent = 'Por favor, ingresa tu número de teléfono para buscar tu pedido.';
      container.appendChild(alertEl);
      return;
    }

    input.value = telefonoNormalizado;
    lastSearchedPhone = telefonoNormalizado;
    localStorage.setItem(TRACK_PHONE_KEY, telefonoNormalizado);

    if (!supabaseClient || !window.negocioActual?.id) {
      container.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'alert alert-danger small mb-0';
      errEl.textContent = !supabaseClient
        ? 'No hay conexión con el sistema en este momento.'
        : 'No hay una tienda activa seleccionada.';
      container.appendChild(errEl);
      return;
    }

    if (!silent) {
      container.innerHTML = '<div class="text-center py-4"><div class="spinner-border spinner-border-sm text-success me-2" role="status"></div><span class="small text-muted">Buscando tus pedidos...</span></div>';
    }

    const { data, error } = await supabaseClient.rpc('obtener_mis_pedidos', {
      telefono_input: telefonoNormalizado,
      p_negocio_id: String(window.negocioActual.id)
    });

    if (error) {
      console.error(error);
      stopTrackRefresh();
      container.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'alert alert-danger small mb-0';
      errEl.textContent = 'Ocurrió un error al consultar tus pedidos. Intenta nuevamente.';
      container.appendChild(errEl);
      return;
    }

    container.textContent = '';
    if (!data || data.length === 0) {
      stopTrackRefresh();
      const emptyEl = document.createElement('div');
      emptyEl.className = 'text-center text-muted py-4 small';
      emptyEl.textContent = 'No encontramos pedidos recientes con ese número de teléfono.';
      container.appendChild(emptyEl);
      return;
    }

    data.forEach(pedido => {
      container.appendChild(renderOrderCard(pedido));
    });

    const modalEl = $('#trackOrderModal');
    if (modalEl && modalEl.classList.contains('show')) {
      startTrackRefresh();
    }
  }

  async function cancelarMiPedido(id, btnEl) {
    if (!confirm('¿Deseas cancelar este pedido?')) return;
    const telefonoNormalizado = lastSearchedPhone || normalizePhone($('#trackPhoneInput') ? $('#trackPhoneInput').value : '');
    const negocioId = window.negocioActual?.id ? String(window.negocioActual.id) : '';
    if (!id || !telefonoNormalizado || !negocioId || !supabaseClient) return;

    const origText = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Cancelando...';
    }

    try {
      const { data: canceladoOk, error } = await supabaseClient.rpc('cancelar_pedido', {
        p_id: String(id),
        p_telefono: telefonoNormalizado,
        p_negocio_id: negocioId
      });

      if (error) {
        console.error('Error en cancelar_pedido:', error);
        const msg = (error?.code === 'P0001' && error?.message)
          ? error.message
          : 'Error al intentar cancelar el pedido';
        showToast(msg, 'danger');
        return;
      }

      if (canceladoOk !== true) {
        showToast('No se pudo cancelar: el pedido ya fue aceptado o procesado.', 'warning');
        await buscarMiPedido();
        return;
      }

      showToast('Pedido cancelado correctamente');
      await buscarMiPedido();
      loadProducts({ silent: true, syncCart: false, notifyCartChanges: false }).catch(() => {});
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origText;
      }
    }
  }

  window.buscarMiPedido = buscarMiPedido;
  window.cancelarMiPedido = cancelarMiPedido;

  document.addEventListener('DOMContentLoaded', () => {
    const modalEl = $('#trackOrderModal');
    const inputEl = $('#trackPhoneInput');
    const btnEl = $('#btnTrackOrder');

    if (btnEl) btnEl.addEventListener('click', () => buscarMiPedido(false));
    if (inputEl) {
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          buscarMiPedido(false);
        }
      });
    }
    if (modalEl) {
      modalEl.addEventListener('show.bs.modal', () => {
        const saved = localStorage.getItem(TRACK_PHONE_KEY);
        if (saved && inputEl && !inputEl.value) {
          inputEl.value = saved;
        }
      });
      modalEl.addEventListener('hidden.bs.modal', () => {
        stopTrackRefresh();
      });
    }
  });
})();

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .catch(err => console.warn('Error al registrar Service Worker:', err));
  });
}
