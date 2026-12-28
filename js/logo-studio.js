// ARCHIVO: js/logo-studio.js
// Generador de logos vectoriales (SVG + exportación PNG 512x512) por giro comercial y estilo.
(function (global) {
  'use strict';

  const ESTILOS_LOGO = {
    minimalista: { label: 'Insignia Minimalista', desc: 'Contenedor moderno redondeado con ícono y acento' },
    circular: { label: 'Sello Circular', desc: 'Anillo clásico de marca con símbolo central' },
    monograma: { label: 'Monograma Tipográfico', desc: 'Iniciales limpias sobre geometría estructurada' },
    emblema: { label: 'Emblema Artesanal', desc: 'Escudo elegante con ícono e iniciales' },
    duotono: { label: 'Marco Duotono', desc: 'Contraste geométrico bicolor de alto impacto' }
  };

  // Rutas vectoriales limpias en sistema 0..24 (se escalan al centro del SVG 512x512)
  const ICONOS_GIRO_PATHS = {
    panaderia: `
      <path d="M5 17C5 11.5 8.5 7.5 12 7.5C15.5 7.5 19 11.5 19 17Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <path d="M9.5 17C9.5 14 14.5 14 14.5 17" fill="currentColor" opacity="0.9"/>
      <path d="M15.2 8.2V5.5H17.5V9.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="3.5" y1="17.5" x2="20.5" y2="17.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <circle cx="12" cy="11.2" r="1.1" fill="ACCENT_COLOR"/>
    `,
    cafeteria: `
      <path d="M5 10H15.5V14.5C15.5 17.3 13.3 19.5 10.25 19.5C7.2 19.5 5 17.3 5 14.5V10Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <path d="M15.5 11H17.5C18.9 11 20 12.1 20 13.5C20 14.9 18.9 16 17.5 16H15.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M8.2 7.2C8.2 5.9 9.2 5.6 9.2 4.3" fill="none" stroke="ACCENT_COLOR" stroke-width="1.7" stroke-linecap="round"/>
      <path d="M12.2 7.2C12.2 5.9 13.2 5.6 13.2 4.3" fill="none" stroke="ACCENT_COLOR" stroke-width="1.7" stroke-linecap="round"/>
      <line x1="4" y1="21" x2="17" y2="21" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    `,
    restaurante: `
      <path d="M4.5 16.5C4.5 12 7.8 9 12 9C16.2 9 19.5 12 19.5 16.5H4.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <circle cx="12" cy="7.2" r="1.4" fill="ACCENT_COLOR"/>
      <line x1="3.5" y1="19" x2="20.5" y2="19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    `,
    botica: `
      <rect x="4.5" y="4.5" width="15" height="15" rx="4" fill="none" stroke="currentColor" stroke-width="1.9"/>
      <path d="M12 8.2V15.8M8.2 12H15.8" stroke="ACCENT_COLOR" stroke-width="2.4" stroke-linecap="round"/>
    `,
    ferreteria: `
      <path d="M14.7 6.3a4 4 0 0 0-5.3 5.3l-4.6 4.6a1.6 1.6 0 0 0 2.3 2.3l4.6-4.6a4 4 0 0 0 5.3-5.3l-2.1 2.1-2.3-.2-.2-2.3 2.3-1.9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="17.5" cy="17.5" r="2.2" fill="ACCENT_COLOR"/>
    `,
    ropa: `
      <path d="M12 7.2a1.7 1.7 0 1 1 1.7-1.7c0 .8-.5 1.3-1.7 1.9V9l7.2 4.6c.8.5.4 1.8-.6 1.8H5.4c-1 0-1.4-1.3-.6-1.8L12 9z" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round"/>
      <circle cx="12" cy="12.5" r="1.3" fill="ACCENT_COLOR"/>
    `,
    licoreria: `
      <path d="M7.5 4.5H16.5L15.4 10.2C15.1 12.1 13.7 13.4 12 13.4C10.3 13.4 8.9 12.1 8.6 10.2L7.5 4.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <line x1="12" y1="13.5" x2="12" y2="19.5" stroke="currentColor" stroke-width="1.9"/>
      <line x1="8.5" y1="19.5" x2="15.5" y2="19.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
      <path d="M8.5 8.5H15.5" stroke="ACCENT_COLOR" stroke-width="1.8" stroke-linecap="round"/>
    `,
    libreria: `
      <path d="M4.5 6.5C4.5 5.4 5.4 4.5 6.5 4.5H12V19.5H6.5C5.4 19.5 4.5 18.6 4.5 17.5V6.5Z" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round"/>
      <path d="M19.5 6.5C19.5 5.4 18.6 4.5 17.5 4.5H12V19.5H17.5C18.6 19.5 19.5 18.6 19.5 17.5V6.5Z" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round"/>
      <circle cx="15.6" cy="9.2" r="1.2" fill="ACCENT_COLOR"/>
    `,
    minimarket: `
      <path d="M5.5 10.5H18.5L17.2 18.5H6.8L5.5 10.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <path d="M8.5 10.5L10.5 5.5M15.5 10.5L13.5 5.5" stroke="ACCENT_COLOR" stroke-width="1.9" stroke-linecap="round"/>
      <line x1="9.5" y1="13.5" x2="9.5" y2="16" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
      <line x1="14.5" y1="13.5" x2="14.5" y2="16" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
    `,
    veterinaria: `
      <circle cx="8" cy="8.2" r="1.6" fill="ACCENT_COLOR"/>
      <circle cx="12" cy="6.6" r="1.6" fill="ACCENT_COLOR"/>
      <circle cx="16" cy="8.2" r="1.6" fill="ACCENT_COLOR"/>
      <path d="M12 11.2C9.5 11.2 7.5 13.4 7.5 15.8C7.5 17.8 9.2 18.8 10.8 18.4C11.5 18.2 12.5 18.2 13.2 18.4C14.8 18.8 16.5 17.8 16.5 15.8C16.5 13.4 14.5 11.2 12 11.2Z" fill="none" stroke="currentColor" stroke-width="1.9"/>
    `,
    peluqueria: `
      <circle cx="7.5" cy="16.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.85"/>
      <circle cx="16.5" cy="16.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.85"/>
      <line x1="9.3" y1="14.7" x2="16.8" y2="5.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
      <line x1="14.7" y1="14.7" x2="7.2" y2="5.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
      <circle cx="12" cy="11.5" r="1.1" fill="ACCENT_COLOR"/>
    `,
    taller: `
      <circle cx="12" cy="12" r="3.4" fill="none" stroke="ACCENT_COLOR" stroke-width="2.1"/>
      <path d="M12 4.5V6.5M12 17.5V19.5M4.5 12H6.5M17.5 12H19.5M6.7 6.7L8.1 8.1M15.9 15.9L17.3 17.3M17.3 6.7L15.9 8.1M8.1 15.9L6.7 17.3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    `,
    general: `
      <path d="M6 8.5H18L19 19.5H5L6 8.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>
      <path d="M9 8.5V7C9 5.3 10.3 4 12 4C13.7 4 15 5.3 15 7V8.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
      <circle cx="12" cy="13.8" r="1.6" fill="ACCENT_COLOR"/>
    `
  };

  function normalizarHex(val, fallback) {
    const s = String(val || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) {
      return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
    }
    return fallback;
  }

  function hexToRgb(hex) {
    const h = normalizarHex(hex, '#1B4D3E');
    return {
      r: parseInt(h.slice(1, 3), 16),
      g: parseInt(h.slice(3, 5), 16),
      b: parseInt(h.slice(5, 7), 16)
    };
  }

  function luminancia({ r, g, b }) {
    const f = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function contraste(hexA, hexB) {
    const l1 = luminancia(hexToRgb(hexA));
    const l2 = luminancia(hexToRgb(hexB));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function elegirTextoSobreFondo(bgHex) {
    const cBlanco = contraste(bgHex, '#FFFFFF');
    const cOscuro = contraste(bgHex, '#111827');
    return cOscuro > cBlanco + 0.5 ? '#111827' : '#FFFFFF';
  }

  function oscurecerHex(hex, factor = 0.24) {
    const { r, g, b } = hexToRgb(hex);
    const d = (v) => Math.max(0, Math.round(v * (1 - factor))).toString(16).padStart(2, '0');
    return `#${d(r)}${d(g)}${d(b)}`.toUpperCase();
  }

  function extraerIniciales(nombre, customIniciales = '') {
    const manual = String(customIniciales || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 2);
    if (manual) return manual;

    const STOPWORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'en', 'con', 'a', 'mi', 'tu', 'su', 'sac', 'srl', 'eirl']);
    const palabras = String(nombre || 'Tienda')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const significativas = palabras.filter(w => !STOPWORDS.has(w.toLowerCase()));
    const lista = significativas.length >= 2 ? significativas : palabras;

    if (lista.length >= 2) {
      return (lista[0][0] + lista[1][0]).toUpperCase();
    }
    if (lista.length === 1) {
      return lista[0].slice(0, 2).toUpperCase();
    }
    return 'TI';
  }

  function escXml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function obtenerPaletaPorGiro(tipoNegocio) {
    const g = (global.GIROS_CONFIG && typeof global.GIROS_CONFIG.obtenerGiro === 'function')
      ? global.GIROS_CONFIG.obtenerGiro(tipoNegocio)
      : null;
    if (g && g.colores) {
      return {
        primario: normalizarHex(g.colores.primario, '#1B4D3E'),
        secundario: normalizarHex(g.colores.acento, '#D9822B'),
        fondoSuave: normalizarHex(g.colores.fondoSuave, '#F6F0E2'),
        usaFuenteSans: Boolean(g.usaFuenteSans)
      };
    }
    return {
      primario: '#1B4D3E',
      secundario: '#D9822B',
      fondoSuave: '#F6F0E2',
      usaFuenteSans: false
    };
  }

  function construirConfigLogo(opts = {}) {
    const tipo = String(opts.tipo_negocio || 'general').trim().toLowerCase();
    const paleta = obtenerPaletaPorGiro(tipo);
    const estiloRaw = String(opts.estilo || 'minimalista').trim().toLowerCase();
    const estilo = Object.prototype.hasOwnProperty.call(ESTILOS_LOGO, estiloRaw) ? estiloRaw : 'minimalista';
    const colorPrimario = normalizarHex(opts.color_primario, paleta.primario);
    const colorSecundario = normalizarHex(opts.color_secundario, paleta.secundario);
    const nombre = String(opts.nombre || 'Mi Tienda').trim() || 'Mi Tienda';
    const iniciales = extraerIniciales(nombre, opts.iniciales);
    const usarFuenteSans = opts.fuente === 'sans' ? true : (opts.fuente === 'serif' ? false : paleta.usaFuenteSans);

    return {
      nombre,
      tipo_negocio: Object.prototype.hasOwnProperty.call(ICONOS_GIRO_PATHS, tipo) ? tipo : 'general',
      estilo,
      iniciales,
      color_primario: colorPrimario,
      color_secundario: colorSecundario,
      usarFuenteSans
    };
  }

  function renderIconGroup(tipoNegocio, accentColor, fgColor, transformAttr) {
    const rawPath = ICONOS_GIRO_PATHS[tipoNegocio] || ICONOS_GIRO_PATHS.general;
    const resolved = rawPath.replace(/ACCENT_COLOR/g, accentColor);
    return `<g transform="${transformAttr}" color="${fgColor}">${resolved}</g>`;
  }

  function renderSvgMarkup(rawOpts = {}) {
    const cfg = construirConfigLogo(rawOpts);
    const p = cfg.color_primario;
    const pDark = oscurecerHex(p, 0.25);
    const s = cfg.color_secundario;
    const fg = elegirTextoSobreFondo(p);
    const accentSafe = contraste(p, s) >= 2.2 ? s : (fg === '#FFFFFF' ? '#FBBF24' : '#1F2937');
    const fontFamily = cfg.usarFuenteSans
      ? 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
      : 'Georgia, Cambria, Times New Roman, serif';
    const initialsEsc = escXml(cfg.iniciales);
    const nombreEsc = escXml(cfg.nombre.slice(0, 22));

    let body = '';
    if (cfg.estilo === 'circular') {
      body = `
        <circle cx="256" cy="256" r="236" fill="url(#bgGrad)"/>
        <circle cx="256" cy="256" r="212" fill="none" stroke="${accentSafe}" stroke-width="8" opacity="0.9"/>
        <circle cx="256" cy="256" r="194" fill="none" stroke="${fg}" stroke-width="2" opacity="0.25"/>
        ${renderIconGroup(cfg.tipo_negocio, accentSafe, fg, 'translate(136, 98) scale(10)')}
        <text x="256" y="408" text-anchor="middle" fill="${fg}" font-family="${fontFamily}" font-size="68" font-weight="800" letter-spacing="6">${initialsEsc}</text>
      `;
    } else if (cfg.estilo === 'monograma') {
      body = `
        <rect x="24" y="24" width="464" height="464" rx="116" fill="url(#bgGrad)"/>
        <rect x="48" y="48" width="416" height="416" rx="96" fill="none" stroke="${accentSafe}" stroke-width="8" opacity="0.88"/>
        <text x="256" y="316" text-anchor="middle" fill="${fg}" font-family="${fontFamily}" font-size="210" font-weight="800" letter-spacing="-4">${initialsEsc}</text>
        <rect x="156" y="356" width="200" height="12" rx="6" fill="${accentSafe}"/>
        <circle cx="394" cy="118" r="20" fill="${accentSafe}"/>
      `;
    } else if (cfg.estilo === 'emblema') {
      body = `
        <path d="M256 26 L456 84 V246 C456 364 366 446 256 486 C146 446 56 364 56 246 V84 Z" fill="url(#bgGrad)" stroke="${accentSafe}" stroke-width="10" stroke-linejoin="round"/>
        <path d="M256 50 L432 102 V244 C432 346 352 418 256 456 C160 418 80 346 80 244 V102 Z" fill="none" stroke="${fg}" stroke-width="2.5" opacity="0.28"/>
        ${renderIconGroup(cfg.tipo_negocio, accentSafe, fg, 'translate(148, 108) scale(9)')}
        <line x1="146" y1="336" x2="366" y2="336" stroke="${accentSafe}" stroke-width="5" stroke-linecap="round"/>
        <text x="256" y="408" text-anchor="middle" fill="${fg}" font-family="${fontFamily}" font-size="60" font-weight="800" letter-spacing="8">${initialsEsc}</text>
      `;
    } else if (cfg.estilo === 'duotono') {
      body = `
        <rect x="24" y="24" width="464" height="464" rx="232" fill="#FFFFFF"/>
        <circle cx="256" cy="256" r="224" fill="none" stroke="${p}" stroke-width="18"/>
        <path d="M72 256 A184 184 0 0 1 440 256 Z" fill="${p}"/>
        <path d="M72 256 A184 184 0 0 0 440 256 Z" fill="${s}" opacity="0.18"/>
        ${renderIconGroup(cfg.tipo_negocio, accentSafe, fg, 'translate(160, 82) scale(8)')}
        <text x="256" y="346" text-anchor="middle" fill="${p}" font-family="${fontFamily}" font-size="76" font-weight="800" letter-spacing="6">${initialsEsc}</text>
        <text x="256" y="392" text-anchor="middle" fill="${pDark}" font-family="system-ui, sans-serif" font-size="22" font-weight="700" letter-spacing="3">${nombreEsc.toUpperCase().slice(0, 14)}</text>
      `;
    } else {
      // minimalista
      body = `
        <rect x="24" y="24" width="464" height="464" rx="124" fill="url(#bgGrad)"/>
        <circle cx="388" cy="124" r="24" fill="${accentSafe}"/>
        ${renderIconGroup(cfg.tipo_negocio, accentSafe, fg, 'translate(106, 94) scale(12.5)')}
        <rect x="136" y="388" width="240" height="44" rx="22" fill="${accentSafe}"/>
        <text x="256" y="419" text-anchor="middle" fill="${elegirTextoSobreFondo(accentSafe)}" font-family="system-ui, sans-serif" font-size="26" font-weight="800" letter-spacing="5">${initialsEsc}</text>
      `;
    }

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Logo de ${nombreEsc}">`,
      '  <defs>',
      `    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">`,
      `      <stop offset="0%" stop-color="${p}"/>`,
      `      <stop offset="100%" stop-color="${pDark}"/>`,
      '    </linearGradient>',
      '  </defs>',
      `  ${body.trim()}`,
      '</svg>'
    ].join('\n');
  }

  function renderToPngBlob(rawOpts = {}, size = 512) {
    const svg = renderSvgMarkup(rawOpts);
    const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('No se pudo inicializar el canvas para exportar el logo.');
          }
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(img, 0, 0, size, size);
          canvas.toBlob((blob) => {
            canvas.width = 0;
            canvas.height = 0;
            try { URL.revokeObjectURL(url); } catch (_) {}
            if (!blob || blob.size <= 0) {
              reject(new Error('No se pudo generar el archivo PNG del logo.'));
              return;
            }
            const file = new File([blob], `logo-${Date.now()}.png`, { type: 'image/png', lastModified: Date.now() });
            resolve({
              blob,
              file,
              ext: 'png',
              mime: 'image/png',
              bytes: blob.size,
              svg,
              previewUrl: URL.createObjectURL(blob)
            });
          }, 'image/png');
        } catch (err) {
          try { URL.revokeObjectURL(url); } catch (_) {}
          reject(err);
        }
      };
      img.onerror = () => {
        try { URL.revokeObjectURL(url); } catch (_) {}
        reject(new Error('No se pudo renderizar el logo SVG.'));
      };
      img.src = url;
    });
  }

  global.LogoStudio = Object.freeze({
    ESTILOS_LOGO,
    ICONOS_GIRO_PATHS,
    construirConfigLogo,
    extraerIniciales,
    renderSvgMarkup,
    renderToPngBlob
  });
})(window);
