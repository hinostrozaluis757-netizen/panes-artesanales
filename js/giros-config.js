// ARCHIVO: js/giros-config.js
// Fuente única de verdad para los 13 giros comerciales (catálogo público, admin de inquilino y súper admin).
(function () {
  'use strict';

  const GIROS_FUENTE_SANS = new Set([
    'botica',
    'ferreteria',
    'libreria',
    'minimarket',
    'veterinaria',
    'taller',
    'general'
  ]);

  const PLANTILLA_GENERAL_BASE = {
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
    },
    adminTituloProductos: 'Gestión de Productos',
    superadminLabel: 'Tienda General / Otros',
    superadminBadgeClass: 'bg-primary-subtle text-primary border border-primary-subtle'
  };

  function crearGiro(personalizacion) {
    return {
      ...PLANTILLA_GENERAL_BASE,
      ...personalizacion,
      colores: {
        ...PLANTILLA_GENERAL_BASE.colores,
        ...(personalizacion.colores || {})
      },
      etiquetasCategoria: {
        ...(personalizacion.etiquetasCategoria || {})
      },
      usaFuenteSans: GIROS_FUENTE_SANS.has(personalizacion.clave)
    };
  }

  const GIROS_DEFINICIONES = {
    panaderia: crearGiro({
      clave: 'panaderia',
      badge: 'HORNO DE BARRO TRADICIONAL',
      badgeIcon: 'bi-fire',
      titulo: 'Tradición en cada camino',
      subtitulo: 'Especialistas en pancitos artesanales rellenos recién salidos del horno y sánguches a la leña.',
      subtituloMarca: '• Panes Artesanales •',
      cartaSubtitulo: 'Horneados todos los días desde las 5:00 a.m.',
      cartaTitulo: 'Nuestra Carta Artesanal',
      textoNavCarta: 'Carta Completa',
      textoHeroBtn: 'Ver Carta Completa',
      icono: 'bi-shop',
      usaHornoSvg: true,
      descripcionFooter: 'Especialistas en pancitos artesanales al horno de barro y sánguches a la leña.',
      heroImagen: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=1920&q=80',
      imagenProductoFallback: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80',
      colores: {
        primario: '#1B4D3E',
        secundario: '#12352A',
        acento: '#D9822B',
        acentoHover: '#b86b1f',
        fondoSuave: '#F6F0E2',
        fondoClaro: '#FDFBF7'
      },
      categoriasDefault: ['Salados', 'Dulces', 'Sánguches', 'Bebidas'],
      etiquetasCategoria: {
        Salados: '🥖 Panes Salados',
        Dulces: '🥨 Panes Dulces',
        'Sánguches': '🥪 Sánguches',
        Bebidas: '☕ Combos y Bebidas'
      },
      adminTituloProductos: 'Gestión de Carta',
      superadminLabel: 'Panadería / Pastelería',
      superadminBadgeClass: 'bg-warning-subtle text-dark border border-warning-subtle'
    }),
    botica: crearGiro({
      clave: 'botica',
      badge: 'Atención 24/7 • Delivery Rápido',
      badgeIcon: 'bi-capsule-pill',
      titulo: 'Salud y Bienestar a tu alcance',
      subtitulo: 'Medicamentos garantizados, vitaminas y productos de cuidado personal con envío seguro a tu hogar.',
      subtituloMarca: '• Salud y Bienestar •',
      cartaSubtitulo: 'Productos farmacéuticos verificados y atención inmediata',
      cartaTitulo: 'Catálogo de Salud y Cuidado',
      textoNavCarta: 'Catálogo',
      textoHeroBtn: 'Ver Catálogo',
      icono: 'bi-capsule',
      descripcionFooter: 'Tu botica de confianza con despacho seguro y asesoría directa.',
      heroImagen: 'https://images.unsplash.com/photo-1587854692152-cbe660dbde88?auto=format&fit=crop&w=1920&q=80',
      imagenProductoFallback: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=600&q=80',
      colores: {
        primario: '#0F766E',
        secundario: '#0B4F4A',
        acento: '#0284C7',
        acentoHover: '#0369A1',
        fondoSuave: '#E6F4F1',
        fondoClaro: '#F7FCFB'
      },
      categoriasDefault: ['Medicamentos', 'Vitaminas y Suplementos', 'Cuidado Personal', 'Bebés y Mamá'],
      etiquetasCategoria: {
        Medicamentos: '💊 Medicamentos',
        'Vitaminas y Suplementos': '🧴 Vitaminas y Suplementos',
        Vitaminas: '🧴 Vitaminas',
        'Cuidado Personal': '🧼 Cuidado Personal',
        'Bebés y Mamá': '👶 Bebés y Mamá'
      },
      adminTituloProductos: 'Gestión de Inventario y Farmacia',
      superadminLabel: 'Botica / Farmacia',
      superadminBadgeClass: 'bg-info-subtle text-info-emphasis border border-info-subtle'
    }),
    restaurante: crearGiro({
      clave: 'restaurante',
      badge: 'Cocina al Momento • Delivery Express',
      badgeIcon: 'bi-fire',
      titulo: 'El mejor sabor de la ciudad',
      subtitulo: 'Platos preparados al instante con ingredientes frescos, porciones generosas y envío directo a tu mesa.',
      subtituloMarca: '• Cocina & Sabor •',
      cartaSubtitulo: 'Preparados al momento con ingredientes seleccionados',
      cartaTitulo: 'Nuestra Carta del Día',
      textoNavCarta: 'Carta Completa',
      textoHeroBtn: 'Ver Carta Completa',
      icono: 'bi-egg-fried',
      descripcionFooter: 'Sabor casero y cocina al instante directo desde nuestra cocina a tu puerta.',
      heroImagen: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1920&q=80',
      imagenProductoFallback: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80',
      colores: {
        primario: '#991B1B',
        secundario: '#6B1111',
        acento: '#D97706',
        acentoHover: '#B45309',
        fondoSuave: '#FDF2E9',
        fondoClaro: '#FFFBF7'
      },
      categoriasDefault: ['Entradas', 'Platos de Fondo', 'Parrillas y Brasas', 'Postres', 'Bebidas'],
      etiquetasCategoria: {
        Entradas: '🥗 Entradas',
        'Platos de Fondo': '🍽️ Platos de Fondo',
        Fondos: '🍽️ Fondos',
        'Parrillas y Brasas': '🔥 Parrillas y Brasas',
        Postres: '🍮 Postres',
        Bebidas: '🥤 Bebidas'
      },
      adminTituloProductos: 'Gestión de Carta',
      superadminLabel: 'Restaurante / Comida Rápida',
      superadminBadgeClass: 'bg-danger-subtle text-danger border border-danger-subtle'
    }),
    ferreteria: crearGiro({
      clave: 'ferreteria',
      badge: 'Stock Garantizado • Asesoría Técnica',
      badgeIcon: 'bi-tools',
      titulo: 'Todo para tu obra y hogar',
      subtitulo: 'Herramientas profesionales, materiales eléctricos, pinturas y acabados con despacho directo a tu proyecto.',
      subtituloMarca: '• Ferretería & Obra •',
      cartaSubtitulo: 'Calidad industrial y precios competitivos para tu proyecto',
      cartaTitulo: 'Catálogo de Herramientas y Materiales',
      textoNavCarta: 'Catálogo',
      textoHeroBtn: 'Ver Catálogo',
      icono: 'bi-tools',
      descripcionFooter: 'Soluciones en herramientas, gasfitería, electricidad y materiales de construcción.',
      heroImagen: 'https://images.unsplash.com/photo-1504148455328-c376907d081c?auto=format&fit=crop&w=1920&q=80',
      imagenProductoFallback: 'https://images.unsplash.com/photo-1581147036324-c17ac41dfa6c?auto=format&fit=crop&w=600&q=80',
      colores: {
        primario: '#1E293B',
        secundario: '#0F172A',
        acento: '#D97706',
        acentoHover: '#B45309',
        fondoSuave: '#F3F4F6',
        fondoClaro: '#FAFAFA'
      },
      categoriasDefault: ['Herramientas', 'Pinturas y Acabados', 'Electricidad y Gasfitería', 'Construcción'],
      etiquetasCategoria: {
        Herramientas: '🛠️ Herramientas',
        'Pinturas y Acabados': '🎨 Pinturas y Acabados',
        Pinturas: '🎨 Pinturas',
        'Electricidad y Gasfitería': '⚡ Electricidad y Gasfitería',
        'Gasfitería': '🚿 Gasfitería',
        Electricidad: '⚡ Electricidad',
        'Construcción': '🧱 Construcción'
      },
      adminTituloProductos: 'Gestión de Catálogo e Inventario',
      superadminLabel: 'Ferretería / Construcción',
      superadminBadgeClass: 'bg-secondary-subtle text-dark border border-secondary-subtle'
    }),
    ropa: crearGiro({
      clave: 'ropa',
      badge: 'Nueva Colección • Moda & Estilo',
      badgeIcon: 'bi-stars',
      titulo: 'Viste tu mejor versión',
      subtitulo: 'Prendas exclusivas, cortes actuales y accesorios seleccionados para elevar tu estilo cada día.',
      subtituloMarca: '• Moda & Boutique •',
      cartaSubtitulo: 'Tendencias y prendas listas para entrega',
      cartaTitulo: 'Catálogo de Temporada',
      textoNavCarta: 'Colección',
      textoHeroBtn: 'Ver Colección',
      icono: 'bi-handbag-fill',
      descripcionFooter: 'Moda, estilo y prendas de calidad con atención personalizada y envíos rápidos.',
      heroImagen: 'https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=1920&q=80',
      imagenProductoFallback: 'https://images.unsplash.com/photo-1489987707025-afc232f7ea0f?auto=format&fit=crop&w=600&q=80',
      colores: {
        primario: '#18181B',
        secundario: '#09090B',
        acento: '#D4AF37',
        acentoHover: '#EC4899',
        fondoSuave: '#F4F4F5',
        fondoClaro: '#FAFAFA'
      },
      categoriasDefault: ['Polos', 'Pantalones', 'Vestidos', 'Casacas', 'Accesorios'],
      etiquetasCategoria: {
        Polos: '👕 Polos',
        Pantalones: '👖 Pantalones',
        Vestidos: '👗 Vestidos',
        Casacas: '🧥 Casacas',
        Accesorios: '👜 Accesorios'
      },
      adminTituloProductos: 'Gestión de Colección y Prendas',
      superadminLabel: 'Ropa / Boutique / Calzado',
      superadminBadgeClass: 'bg-dark text-white border border-dark'
    }),
    licoreria: crearGiro({
      clave: 'licoreria',
      badge: 'Delivery Nocturno • Licores Originales',
      badgeIcon: 'bi-stars',
      titulo: 'Brinda en cada ocasión especial',
      subtitulo: 'Cervezas bien heladas, vinos seleccionados, destilados y combos listos para tu reunión.',
      subtituloMarca: '• Licorería & Cavas •',
      cartaSubtitulo: 'Bebidas y combos listos para disfrutar',
      cartaTitulo: 'Carta de Licores y Combos',
      icono: 'bi-cup-straw',
      descripcionFooter: 'Licores originales, bebidas heladas y despacho rápido.',
      heroImagen: 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#3B0764',
        secundario: '#1E1B4B',
        acento: '#F59E0B',
        acentoHover: '#D97706',
        fondoSuave: '#F5F3FF'
      },
      categoriasDefault: ['Cervezas', 'Vinos', 'Whisky y Ron', 'Pisco y Espumantes', 'Piqueos y Hielo'],
      etiquetasCategoria: {
        Cervezas: '🍺 Cervezas',
        Vinos: '🍷 Vinos',
        'Whisky y Ron': '🥃 Whisky y Ron',
        'Pisco y Espumantes': '🍾 Pisco y Espumantes',
        'Piqueos y Hielo': '🧊 Piqueos y Hielo'
      },
      adminTituloProductos: 'Gestión de Cavas y Licores',
      superadminLabel: 'Licorería / Bodega de Licores',
      superadminBadgeClass: 'bg-dark-subtle text-dark border border-dark-subtle'
    }),
    libreria: crearGiro({
      clave: 'libreria',
      badge: 'Útiles • Oficina • Creatividad',
      badgeIcon: 'bi-journal-bookmark-fill',
      titulo: 'Todo para estudiar, trabajar y crear',
      subtitulo: 'Útiles escolares, papelería premium, artículos de oficina y detalles especiales en un solo lugar.',
      subtituloMarca: '• Librería & Bazar •',
      cartaSubtitulo: 'Stock actualizado para colegio y oficina',
      cartaTitulo: 'Catálogo Escolar y Oficina',
      icono: 'bi-book-half',
      descripcionFooter: 'Artículos escolares, oficina, arte y regalos con atención rápida.',
      heroImagen: 'https://images.unsplash.com/photo-1456735190827-d1262f71b8a3?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#0284C7',
        secundario: '#0369A1',
        acento: '#F59E0B',
        acentoHover: '#D97706',
        fondoSuave: '#E0F2FE'
      },
      categoriasDefault: ['Útiles Escolares', 'Oficina', 'Arte y Manualidades', 'Regalos y Detalles'],
      etiquetasCategoria: {
        'Útiles Escolares': '🎒 Útiles Escolares',
        Oficina: '📎 Oficina',
        'Arte y Manualidades': '🎨 Arte y Manualidades',
        'Regalos y Detalles': '🎁 Regalos y Detalles'
      },
      adminTituloProductos: 'Gestión de Librería y Bazar',
      superadminLabel: 'Librería / Bazar / Papelería',
      superadminBadgeClass: 'bg-info-subtle text-primary-emphasis border border-info-subtle'
    }),
    minimarket: crearGiro({
      clave: 'minimarket',
      badge: 'Tu Bodega Moderna • Delivery Rápido',
      badgeIcon: 'bi-lightning-charge-fill',
      titulo: 'Tu compra diaria sin hacer colas',
      subtitulo: 'Abarrotes, bebidas frías, lácteos, snacks y productos de limpieza directo a tu puerta.',
      subtituloMarca: '• Minimarket •',
      cartaSubtitulo: 'Despensa y conveniencia al mejor precio',
      cartaTitulo: 'Catálogo Minimarket',
      icono: 'bi-basket2-fill',
      descripcionFooter: 'Minimarket completo con entrega ágil y compra segura.',
      heroImagen: 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#047857',
        secundario: '#064E3B',
        acento: '#F97316',
        acentoHover: '#EA580C',
        fondoSuave: '#ECFDF5'
      },
      categoriasDefault: ['Abarrotes', 'Bebidas', 'Snacks', 'Limpieza y Hogar', 'Lácteos'],
      etiquetasCategoria: {
        Abarrotes: '🛒 Abarrotes',
        Bebidas: '🥤 Bebidas',
        Snacks: '🍿 Snacks',
        'Limpieza y Hogar': '🧹 Limpieza y Hogar',
        'Lácteos': '🥛 Lácteos'
      },
      adminTituloProductos: 'Gestión de Inventario Minimarket',
      superadminLabel: 'Minimarket / Abarrotes',
      superadminBadgeClass: 'bg-success-subtle text-success-emphasis border border-success-subtle'
    }),
    cafeteria: crearGiro({
      clave: 'cafeteria',
      badge: 'Café de Especialidad • Postres & Jugos',
      badgeIcon: 'bi-cup-hot-fill',
      titulo: 'Un respiro delicioso en tu día',
      subtitulo: 'Cafés recién pasados, jugos naturales, sánguches y postres artesanales preparados al momento.',
      subtituloMarca: '• Cafetería & Juguería •',
      cartaSubtitulo: 'Preparaciones frescas al instante',
      cartaTitulo: 'Nuestra Carta',
      textoNavCarta: 'Carta',
      textoHeroBtn: 'Ver Carta',
      icono: 'bi-cup-hot-fill',
      descripcionFooter: 'Café de calidad, jugos frescos y antojos dulces con pedido directo.',
      heroImagen: 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#4A2C2A',
        secundario: '#2C1810',
        acento: '#D97706',
        acentoHover: '#B45309',
        fondoSuave: '#FEF3C7'
      },
      categoriasDefault: ['Cafés', 'Jugos y Batidos', 'Postres', 'Sánguches'],
      etiquetasCategoria: {
        'Cafés': '☕ Cafés',
        'Jugos y Batidos': '🥤 Jugos y Batidos',
        Postres: '🍰 Postres',
        'Sánguches': '🥪 Sánguches'
      },
      adminTituloProductos: 'Gestión de Carta Cafetería',
      superadminLabel: 'Cafetería / Juguería',
      superadminBadgeClass: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'
    }),
    veterinaria: crearGiro({
      clave: 'veterinaria',
      badge: 'Amor y Cuidado para tu Mascota',
      badgeIcon: 'bi-heart-fill',
      titulo: 'Todo para el bienestar de tu engreído',
      subtitulo: 'Alimento balanceado, farmacia veterinaria, higiene y accesorios para perros y gatos.',
      subtituloMarca: '• Veterinaria & Pet Shop •',
      cartaSubtitulo: 'Nutrición y cuidado para cada etapa',
      cartaTitulo: 'Catálogo Pet Shop',
      icono: 'bi-heart-pulse-fill',
      descripcionFooter: 'Nutrición, salud e higiene animal con envío rápido.',
      heroImagen: 'https://images.unsplash.com/photo-1548199973-03cce0bbc87b?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#0D9488',
        secundario: '#115E59',
        acento: '#F97316',
        acentoHover: '#EA580C',
        fondoSuave: '#F0FDFA'
      },
      categoriasDefault: ['Alimentos', 'Farmacia Vet', 'Higiene y Baño', 'Accesorios y Juguetes'],
      etiquetasCategoria: {
        Alimentos: '🦴 Alimentos',
        'Farmacia Vet': '🩺 Farmacia Vet',
        'Higiene y Baño': '🛁 Higiene y Baño',
        'Accesorios y Juguetes': '🎾 Accesorios y Juguetes'
      },
      adminTituloProductos: 'Gestión de Pet Shop y Vet',
      superadminLabel: 'Veterinaria / Pet Shop',
      superadminBadgeClass: 'bg-success-subtle text-success border border-success-subtle'
    }),
    peluqueria: crearGiro({
      clave: 'peluqueria',
      badge: 'Estilo • Barbería • Belleza',
      badgeIcon: 'bi-scissors',
      titulo: 'Resalta tu mejor estilo hoy',
      subtitulo: 'Cortes modernos, barbería profesional, tratamientos capilares y productos de cuidado personal.',
      subtituloMarca: '• Peluquería & Spa •',
      cartaSubtitulo: 'Servicios y cuidado capilar profesional',
      cartaTitulo: 'Servicios y Productos',
      icono: 'bi-scissors',
      descripcionFooter: 'Imagen personal, barbería y belleza con reservas y compras en línea.',
      heroImagen: 'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#3F1D38',
        secundario: '#240E20',
        acento: '#EC4899',
        acentoHover: '#DB2777',
        fondoSuave: '#FDF2F8'
      },
      categoriasDefault: ['Cortes y Peinados', 'Barbería', 'Tratamientos Capilares', 'Cuidado y Styling'],
      etiquetasCategoria: {
        'Cortes y Peinados': '✂️ Cortes y Peinados',
        'Barbería': '💈 Barbería',
        'Tratamientos Capilares': '✨ Tratamientos',
        'Cuidado y Styling': '🧴 Cuidado y Styling'
      },
      adminTituloProductos: 'Gestión de Servicios y Productos',
      superadminLabel: 'Peluquería / Barbería / Spa',
      superadminBadgeClass: 'bg-danger-subtle text-danger-emphasis border border-danger-subtle'
    }),
    taller: crearGiro({
      clave: 'taller',
      badge: 'Servicio Automotriz • Repuestos',
      badgeIcon: 'bi-gear-wide-connected',
      titulo: 'Potencia y seguridad para tu vehículo',
      subtitulo: 'Lubricantes certificados, repuestos, baterías y mantenimiento confiable para autos y motos.',
      subtituloMarca: '• Taller & Repuestos •',
      cartaSubtitulo: 'Repuestos y lubricantes en stock',
      cartaTitulo: 'Catálogo Automotriz',
      icono: 'bi-wrench-adjustable-circle-fill',
      descripcionFooter: 'Mantenimiento preventivo, lubricantes y repuestos con atención ágil.',
      heroImagen: 'https://images.unsplash.com/photo-1486262715619-67b85e0b08d3?auto=format&fit=crop&w=1920&q=80',
      colores: {
        primario: '#1E293B',
        secundario: '#0F172A',
        acento: '#EF4444',
        acentoHover: '#DC2626',
        fondoSuave: '#F1F5F9'
      },
      categoriasDefault: ['Lubricantes y Aceites', 'Repuestos', 'Baterías y Llantas', 'Accesorios Auto'],
      etiquetasCategoria: {
        'Lubricantes y Aceites': '🛢️ Lubricantes',
        Repuestos: '🔩 Repuestos',
        'Baterías y Llantas': '🔋 Baterías y Llantas',
        'Accesorios Auto': '🚗 Accesorios Auto'
      },
      adminTituloProductos: 'Gestión de Repuestos y Servicios',
      superadminLabel: 'Taller Mecánico / Repuestos',
      superadminBadgeClass: 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle'
    }),
    general: crearGiro(PLANTILLA_GENERAL_BASE)
  };

  function obtenerGiro(tipoNegocio) {
    const clave = String(tipoNegocio || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(GIROS_DEFINICIONES, clave)
      ? GIROS_DEFINICIONES[clave]
      : GIROS_DEFINICIONES.general;
  }

  function obtenerCategoriasAdmin(tipoNegocio) {
    const g = obtenerGiro(tipoNegocio);
    return {
      tituloProductos: g.adminTituloProductos || 'Gestión de Productos',
      categorias: (g.categoriasDefault || []).map(catVal => ({
        value: catVal,
        label: (g.etiquetasCategoria && g.etiquetasCategoria[catVal]) || catVal
      })),
      etiquetas: { ...(g.etiquetasCategoria || {}) }
    };
  }

  function obtenerKitDisenoAdmin(tipoNegocio) {
    const g = obtenerGiro(tipoNegocio);
    return {
      primario: g.colores.primario,
      secundario: g.colores.acento,
      titulo: g.titulo,
      subtitulo: g.subtitulo,
      badge: g.badge,
      textoBtn: g.textoHeroBtn || 'Ver Catálogo',
      icono: g.icono || 'bi-shop',
      fuente: g.usaFuenteSans ? "'Plus Jakarta Sans', sans-serif" : "'Playfair Display', serif",
      heroImagen: g.heroImagen
    };
  }

  function obtenerFuenteGiro(tipoNegocio) {
    const g = obtenerGiro(tipoNegocio);
    return g.usaFuenteSans ? "'Plus Jakarta Sans', sans-serif" : "'Playfair Display', serif";
  }

  window.GIROS_CONFIG = {
    giros: GIROS_DEFINICIONES,
    GIROS_FUENTE_SANS,
    obtenerGiro,
    obtenerCategoriasAdmin,
    obtenerKitDisenoAdmin,
    obtenerFuenteGiro
  };
})();
