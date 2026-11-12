// shared/optimizer.js
// Clasificación de pestañas por tipo de contenido y estrategias de optimización.

import { callAsync, getDomain } from './utils.js';

/** Preferencias por defecto. */
export const DEFAULT_SETTINGS = {
  refreshIntervalMs: 2500,
  autoOptimize: false,
  memoryThresholdMB: 500,
  excludedDomains: [],
  optimizationMode: 'balanced', // 'aggressive' | 'balanced' | 'manual'
  notificationsEnabled: true,
  suspendMedia: false, // nunca suspender media automáticamente
  sensorProvider: 'degraded', // 'degraded' | 'native' (no implementado)
  stateTTLMinutes: 30,
};

/** Tipos de contenido reconocidos. */
export const KINDS = ['video', 'audio', 'text', 'mixed', 'other'];

/**
 * Pregunta al content script qué tipo de contenido muestra la pestaña.
 * Si no hay content script (página interna o no inyectable), usa un fallback
 * basado en tab.audible y en la URL.
 */
export async function detectTabKind(tab) {
  if (tab.discarded) return 'text'; // descartada: sin DOM; se trata como texto
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'DETECT_CONTENT' });
    if (res) {
      if (res.kind && KINDS.includes(res.kind)) return res.kind;
      if (res.playingVideo) return 'video';
      if (res.playingAudio) return 'audio';
      if (res.video) return 'video';
      if (res.audio) return 'audio';
    }
  } catch {
    // Sin content script: continuamos con el fallback.
  }
  if (tab.audible) return 'audio';
  if (/(youtube|youtu\.be|netflix|twitch|vimeo|dailymotion)/i.test(tab.url || '')) return 'video';
  return 'text';
}

/**
 * Decide la acción a aplicar. Reglas de seguridad:
 * - Nunca se toca la pestaña activa ni dominios excluidos.
 * - Video/audio: nunca suspender automáticamente (solo "reducir" no destructivo),
 *   salvo que el usuario active explícitamente suspendMedia.
 * - Texto: suspensión agresiva (discarded).
 * - Mixto: suspender solo si no es audible y no está en primer plano.
 */
export function decideAction(tab, kind, settings = DEFAULT_SETTINGS) {
  const domain = getDomain(tab.url);
  if (settings.excludedDomains?.includes(domain)) return 'none';
  if (tab.active) return 'none'; // no suspender la pestaña que el usuario está viendo

  switch (kind) {
    case 'video':
    case 'audio':
      return settings.suspendMedia ? 'suspend' : 'reduce';
    case 'text':
      return 'suspend';
    case 'mixed':
      return !tab.audible ? 'suspend' : 'reduce';
    default:
      return tab.audible ? 'reduce' : 'suspend';
  }
}

/** Pide al content script guardar scroll y estado de formularios antes de descartar. */
export async function prepareSuspend(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'PREPARE_SUSPEND' });
    return res?.saved === true;
  } catch {
    return false;
  }
}

/**
 * Descarta (suspende) una pestaña liberando su memoria.
 * Prefiere chrome.tabs.update({discarded:true}); usa chrome.tabs.discard solo como fallback.
 */
export async function suspendTab(tabId) {
  try {
    await chrome.tabs.update(tabId, { discarded: true });
    return true;
  } catch (e) {
    if (typeof chrome.tabs.discard === 'function') {
      await chrome.tabs.discard(tabId); // fallback (API legacy)
      return true;
    }
    throw e;
  }
}

/** Pide al content script liberar recursos secundarios sin interrumpir la reproducción. */
export async function reduceResources(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'REDUCE_RESOURCES' });
    return res || { reduced: false };
  } catch {
    return { reduced: false };
  }
}

/** RAM (MB) de una pestaña vía su proceso; 0 si no tiene proceso (descartada). */
async function measureTabMemory(tabId) {
  try {
    const pid = await callAsync(chrome.processes.getProcessIdForTab, tabId);
    if (pid == null || pid === -1) return 0;
    const info = await callAsync(chrome.processes.getProcessInfo, [pid]);
    return (info?.[0]?.privateMemory || 0) / (1024 * 1024);
  } catch {
    return 0;
  }
}

/**
 * Optimiza una pestaña y devuelve un resumen antes/después.
 * @param {chrome.tabs.Tab} tab
 * @param {object} settings
 * @param {{force?: boolean, knownKind?: string}} opts  force=true fuerza la suspensión de media.
 */
export async function optimizeTab(tab, settings = DEFAULT_SETTINGS, { force = false, knownKind = null } = {}) {
  const kind = knownKind || (await detectTabKind(tab));
  let action = decideAction(tab, kind, settings);

  // "Suspender pese al audio": acción manual que fuerza el descarte de media.
  if (force && (kind === 'video' || kind === 'audio')) action = 'suspend';

  const beforeMB = action === 'none' ? 0 : await measureTabMemory(tab.id);

  let suspended = false;
  let freedMB = 0;
  let note;

  if (action === 'suspend') {
    if (kind === 'text' || kind === 'mixed') await prepareSuspend(tab.id);
    await suspendTab(tab.id);
    suspended = true;
    note = 'Pestaña suspendida (memoria liberada).';
  } else if (action === 'reduce') {
    await reduceResources(tab.id);
    note = 'Media activa: solo se liberaron recursos secundarios (no suspendida).';
  } else {
    note = tab.active ? 'Pestaña activa: no se suspende.' : 'Excluida por configuración.';
  }

  const afterMB = suspended ? 0 : await measureTabMemory(tab.id);
  freedMB = Math.max(0, beforeMB - afterMB);

  return {
    tabId: tab.id,
    title: tab.title || '',
    domain: getDomain(tab.url),
    kind,
    action,
    suspended,
    beforeMB,
    afterMB,
    freedMB,
    note,
  };
}

/** Optimiza todas las pestañas y devuelve un resumen global. */
export async function optimizeAllTabs(settings = DEFAULT_SETTINGS) {
  const tabs = await chrome.tabs.query({});
  const ownUrl = chrome.runtime.getURL('');
  const results = [];

  for (const tab of tabs) {
    if (tab.url && tab.url.startsWith(ownUrl)) continue; // nunca tocar las páginas de la extensión
    results.push(await optimizeTab(tab, settings));
  }

  const suspended = results.filter((r) => r.suspended).length;
  const freedMB = results.reduce((acc, r) => acc + r.freedMB, 0);
  const summary = { suspended, freedMB, results, timestamp: Date.now() };

  if (settings.notificationsEnabled && (suspended > 0 || freedMB > 0.5)) {
    try {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Tab Optimizer',
        message: `${suspended} pestaña(s) suspendida(s) · ${freedMB.toFixed(1)} MB liberados`,
      });
    } catch {
      // Notificaciones no disponibles: ignorar.
    }
  }

  return summary;
}
