// shared/utils.js
// Utilidades puras compartidas por el service worker y las páginas de la extensión
// (popup/dashboard/options). No dependen del DOM ni de APIs de pestañas.

/** Convierte bytes a un texto legible (B, KB, MB, GB). */
export function formatBytes(bytes, decimals = 1) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const value = bytes / Math.pow(k, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

/** Convierte bytes a MB (número) para comparaciones y badges. */
export function bytesToMB(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 0;
  return bytes / (1024 * 1024);
}

/** Devuelve el dominio base de una URL (sin protocolo ni ruta). */
export function getDomain(url) {
  try {
    return new URL(url).hostname || url || '—';
  } catch {
    return url || '—';
  }
}

/** Suma un array de números, ignorando NaN/undefined y devolviendo 0 si está vacío. */
export function sum(values) {
  return (values || []).reduce((acc, n) => acc + (Number.isFinite(n) ? n : 0), 0);
}

/** Etiquetas legibles para los tipos de contenido detectados. */
export const KIND_LABELS = {
  video: 'Video',
  audio: 'Audio',
  text: 'Texto',
  mixed: 'Mixto',
  other: 'Otro',
};

/** Genera un id corto y seguro para claves de almacenamiento. */
export function slug(text) {
  return String(text).replace(/[^a-zA-Z0-9-_.]/g, '_').slice(0, 120);
}

/** Devuelve una promesa que se resuelve tras `ms` milisegundos. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Envuelve una API de chrome.* que puede ser callback-based o promise-based,
 * resolviendo siempre con una promesa y normalizando chrome.runtime.lastError.
 * @param {Function} fn  Función chrome.* a invocar (p. ej. chrome.processes.getProcessInfo).
 * @param  {...any} args Argumentos posicionales (sin incluir el callback).
 * @returns {Promise<any>}
 */
export function callAsync(fn, ...args) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const fail = (err) => { if (!settled) { settled = true; reject(err); } };
    try {
      // Algunas APIs (chrome.processes) son callback-based: pasamos el callback.
      const ret = fn(...args, (value) => {
        const err = chrome.runtime.lastError;
        if (err) fail(new Error(err.message));
        else done(value);
      });
      // Si la API devuelve una promesa (promisificada), la resolvemos con ella.
      if (ret && typeof ret.then === 'function') {
        ret.then(done, fail);
      }
    } catch (e) {
      fail(e);
    }
  });
}
