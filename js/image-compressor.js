// ARCHIVO: js/image-compressor.js
// Utilidad compartida multi-tenant para validar, redimensionar y comprimir imágenes a WebP (< 150 KB).
(function (global) {
  'use strict';

  const DEFAULT_TARGET_MAX_BYTES = 148 * 1000; // < 150 KB tanto en decimal (150 000 B) como binario (153 600 B)
  const DEFAULT_MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB máximo de entrada
  const DEFAULT_MAX_WIDTH = 1200;
  const DEFAULT_MAX_HEIGHT = 1200;
  const DEFAULT_INITIAL_QUALITY = 0.82;
  const DEFAULT_MIN_QUALITY = 0.40;
  const DEFAULT_MIN_DIMENSION = 240;

  const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);

  /** Formatea un tamaño en bytes a texto legible (B, KB, MB). */
  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  /** Verifica los magic bytes del archivo para impedir archivos disfrazados (SVG, GIF, XML, etc.). */
  async function validateImageSignature(file) {
    const slice = file.slice(0, 64);
    const buffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    if (bytes.length < 12) {
      return { ok: false, reason: 'El archivo es demasiado pequeño o está corrupto.' };
    }

    const asciiHead = String.fromCharCode(...bytes.slice(0, 32)).toLowerCase();
    if (asciiHead.includes('<svg') || asciiHead.includes('<?xml') || asciiHead.includes('<!doctype svg')) {
      return { ok: false, reason: 'Formato SVG no permitido por seguridad. Usa únicamente JPG, PNG o WebP.' };
    }

    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return { ok: false, reason: 'Formato GIF no permitido. Usa únicamente JPG, PNG o WebP.' };
    }

    const isJpeg = bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    const isPng =
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A;
    const isWebp =
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;

    if (!isJpeg && !isPng && !isWebp) {
      return { ok: false, reason: 'El archivo no es una imagen JPG, PNG o WebP válida.' };
    }

    return { ok: true };
  }

  /** Valida metadatos, peso máximo de entrada y firma binaria del archivo. */
  async function validateImageFile(file, maxInputBytes = DEFAULT_MAX_INPUT_BYTES) {
    if (!file) {
      throw new Error('No se seleccionó ningún archivo.');
    }

    const name = String(file.name || '').trim().toLowerCase();
    const mime = String(file.type || '').trim().toLowerCase();
    const extMatch = name.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';

    if (ext === 'svg' || mime === 'image/svg+xml' || name.endsWith('.svg')) {
      throw new Error('Formato SVG (.svg) rechazado por seguridad. Sube únicamente imágenes JPG, PNG o WebP.');
    }

    if (ext === 'gif' || mime === 'image/gif' || name.endsWith('.gif')) {
      throw new Error('Formato GIF (.gif) no permitido. Sube únicamente imágenes JPG, PNG o WebP.');
    }

    if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
      throw new Error('Formato no permitido. Solo se aceptan archivos JPG, PNG y WebP.');
    }

    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      throw new Error('Extensión no permitida. Solo se aceptan archivos JPG, PNG y WebP.');
    }

    if (!ext && !mime) {
      throw new Error('No se pudo identificar el formato de imagen. Usa JPG, PNG o WebP.');
    }

    if (file.size <= 0) {
      throw new Error('El archivo seleccionado está vacío.');
    }

    if (file.size > maxInputBytes) {
      throw new Error(
        `El archivo supera el límite de entrada (${formatBytes(maxInputBytes)}; seleccionado: ${formatBytes(file.size)}).`
      );
    }

    const sig = await validateImageSignature(file);
    if (!sig.ok) {
      throw new Error(sig.reason);
    }
  }

  /** Decodifica una imagen File/Blob en un HTMLImageElement. */
  function loadImageElement(file) {
    const tempUrl = URL.createObjectURL(file);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ img, tempUrl });
      img.onerror = () => {
        try { URL.revokeObjectURL(tempUrl); } catch (_) {}
        reject(new Error('No se pudo decodificar la imagen seleccionada.'));
      };
      img.src = tempUrl;
    });
  }

  /** Renderiza el HTMLImageElement en un canvas temporal y devuelve un Blob comprimido. */
  function encodeCanvasBlob(img, width, height, mimeType, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return Promise.reject(new Error('No se pudo inicializar el compresor gráfico del navegador.'));
    }

    if (mimeType === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    return new Promise((resolve) => {
      canvas.toBlob(
        (blob) => {
          canvas.width = 0;
          canvas.height = 0;
          resolve(blob);
        },
        mimeType,
        quality
      );
    });
  }

  /** Busca la mayor calidad dentro de [minQ, maxQ] cuyo Blob no supere targetMaxBytes. */
  async function findBestQualityForSize(img, width, height, mimeType, minQ, maxQ, targetMaxBytes, lowBlobPrecomputed) {
    let bestBlob = lowBlobPrecomputed;
    let bestQ = minQ;
    let lo = minQ;
    let hi = maxQ;

    for (let i = 0; i < 4; i++) {
      const mid = (lo + hi) / 2;
      const probe = await encodeCanvasBlob(img, width, height, mimeType, mid);
      if (probe && probe.size > 0 && probe.size <= targetMaxBytes) {
        bestBlob = probe;
        bestQ = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    return { blob: bestBlob, quality: bestQ };
  }

  function buildOutputFileName(originalName, ext) {
    const rawBase = String(originalName || 'imagen')
      .replace(/\.[^.]+$/, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60);
    return `${rawBase || 'imagen'}.${ext}`;
  }

  /**
   * Valida, redimensiona proporcionalmente y comprime una imagen a WebP (< 150 KB por defecto).
   * @param {File} file
   * @param {Object} [options]
   * @returns {Promise<{blob: Blob, file: File, ext: string, mime: string, width: number, height: number, bytes: number, originalBytes: number, quality: number, previewUrl: string|null}>}
   */
  async function compressToWebp(file, options = {}) {
    const targetMaxBytes = Number(options.targetMaxBytes || DEFAULT_TARGET_MAX_BYTES);
    const maxInputBytes = Number(options.maxInputBytes || DEFAULT_MAX_INPUT_BYTES);
    const maxWidth = Number(options.maxWidth || DEFAULT_MAX_WIDTH);
    const maxHeight = Number(options.maxHeight || DEFAULT_MAX_HEIGHT);
    const initialQuality = Number(options.initialQuality || DEFAULT_INITIAL_QUALITY);
    const minQuality = Number(options.minQuality || DEFAULT_MIN_QUALITY);
    const minDimension = Number(options.minDimension || DEFAULT_MIN_DIMENSION);
    const withPreviewUrl = options.withPreviewUrl !== false;

    await validateImageFile(file, maxInputBytes);

    const { img, tempUrl } = await loadImageElement(file);
    try {
      const origW = img.naturalWidth || img.width;
      const origH = img.naturalHeight || img.height;
      if (!origW || !origH) {
        throw new Error('Dimensiones de imagen inválidas.');
      }

      const initialScale = Math.min(1, maxWidth / origW, maxHeight / origH);
      let curW = Math.max(1, Math.round(origW * initialScale));
      let curH = Math.max(1, Math.round(origH * initialScale));

      let outMime = 'image/webp';
      let outExt = 'webp';
      let probeBlob = await encodeCanvasBlob(img, curW, curH, outMime, initialQuality);

      // Respaldo únicamente si el navegador no soporta codificación WebP en canvas
      if (!probeBlob || probeBlob.type !== 'image/webp') {
        outMime = 'image/jpeg';
        outExt = 'jpg';
        probeBlob = await encodeCanvasBlob(img, curW, curH, outMime, initialQuality);
      }

      if (!probeBlob || probeBlob.size <= 0) {
        throw new Error('No se pudo comprimir la imagen.');
      }

      let finalBlob = probeBlob;
      let finalW = curW;
      let finalH = curH;
      let finalQ = initialQuality;

      if (finalBlob.size > targetMaxBytes) {
        let solved = false;
        let lastSizeAtMinQ = finalBlob.size;

        for (let step = 0; step < 6; step++) {
          if (step > 0) {
            const maxSide = Math.max(curW, curH);
            if (maxSide <= minDimension) break;
            const estFactor = Math.sqrt(targetMaxBytes / Math.max(lastSizeAtMinQ, targetMaxBytes + 1)) * 0.92;
            const scaleFactor = Math.min(0.84, Math.max(0.50, estFactor));
            curW = Math.max(1, Math.round(curW * scaleFactor));
            curH = Math.max(1, Math.round(curH * scaleFactor));
          }

          if (step > 0) {
            const highTry = await encodeCanvasBlob(img, curW, curH, outMime, 0.80);
            if (highTry && highTry.size > 0 && highTry.size <= targetMaxBytes) {
              finalBlob = highTry;
              finalW = curW;
              finalH = curH;
              finalQ = 0.80;
              solved = true;
              break;
            }
          }

          const lowTry = await encodeCanvasBlob(img, curW, curH, outMime, minQuality);
          if (!lowTry || lowTry.size <= 0) {
            throw new Error('No se pudo comprimir la imagen.');
          }

          if (lowTry.size <= targetMaxBytes) {
            const best = await findBestQualityForSize(
              img,
              curW,
              curH,
              outMime,
              minQuality,
              step === 0 ? initialQuality : 0.80,
              targetMaxBytes,
              lowTry
            );
            finalBlob = best.blob;
            finalW = curW;
            finalH = curH;
            finalQ = best.quality;
            solved = true;
            break;
          }

          lastSizeAtMinQ = lowTry.size;
          finalBlob = lowTry;
          finalW = curW;
          finalH = curH;
          finalQ = minQuality;
        }

        // Red de seguridad adicional para imágenes extremadamente ruidosas
        if (!solved && finalBlob.size > targetMaxBytes) {
          for (let emerg = 0; emerg < 3 && finalBlob.size > targetMaxBytes; emerg++) {
            curW = Math.max(120, Math.round(curW * 0.72));
            curH = Math.max(120, Math.round(curH * 0.72));
            const emergQ = Math.max(0.28, minQuality - (emerg + 1) * 0.04);
            const emergBlob = await encodeCanvasBlob(img, curW, curH, outMime, emergQ);
            if (emergBlob && emergBlob.size > 0) {
              finalBlob = emergBlob;
              finalW = curW;
              finalH = curH;
              finalQ = emergQ;
            }
          }
        }

        if (finalBlob.size > targetMaxBytes) {
          throw new Error(
            `No se pudo reducir la imagen por debajo de ${formatBytes(targetMaxBytes)} (resultado: ${formatBytes(finalBlob.size)}).`
          );
        }
      }

      const outName = buildOutputFileName(file.name, outExt);
      const outputFile = new File([finalBlob], outName, {
        type: outMime,
        lastModified: Date.now()
      });

      return {
        blob: finalBlob,
        file: outputFile,
        ext: outExt,
        mime: outMime,
        width: finalW,
        height: finalH,
        bytes: finalBlob.size,
        originalBytes: file.size,
        quality: Number(finalQ.toFixed(2)),
        previewUrl: withPreviewUrl ? URL.createObjectURL(finalBlob) : null
      };
    } finally {
      try { URL.revokeObjectURL(tempUrl); } catch (_) {}
    }
  }

  /** Libera de forma segura la URL de vista previa generada por compressToWebp. */
  function revokePreview(result) {
    if (result && result.previewUrl) {
      try { URL.revokeObjectURL(result.previewUrl); } catch (_) {}
      result.previewUrl = null;
    }
  }

  global.ImageCompressor = Object.freeze({
    DEFAULT_TARGET_MAX_BYTES,
    DEFAULT_MAX_INPUT_BYTES,
    formatBytes,
    validateImageSignature,
    validateImageFile,
    compressToWebp,
    revokePreview
  });
})(window);
