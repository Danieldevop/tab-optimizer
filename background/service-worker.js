// background/service-worker.js
// Service worker (Manifest V3, type: module). Centraliza la recolección de
// métricas, la optimización, las preferencias y la tarea periódica de
// auto-optimización. No conserva estado en memoria: todo se persiste en storage.

import { getBrowserProcessMetrics, getSystemCpu, getSystemMemory, SENSORS_UNAVAILABLE } from '../shared/metrics.js';
import { DEFAULT_SETTINGS, detectTabKind, optimizeAllTabs, optimizeTab } from '../shared/optimizer.js';
import { bytesToMB, getDomain } from '../shared/utils.js';

const SETTINGS_KEY = 'settings';
const STATS_KEY = 'stats';
const ALARM_ID = 'auto-optimize';
const MAX_HISTORY = 20;

// --- Preferencias ------------------------------------------------------------

async function loadSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

// --- Estadísticas (antes/después de optimizar) --------------------------------

async function loadStats() {
  const data = await chrome.storage.local.get(STATS_KEY);
  return data[STATS_KEY] || { last: null, history: [] };
}

async function recordStats(entry) {
  const stats = await loadStats();
  const history = [entry, ...stats.history].slice(0, MAX_HISTORY);
  await chrome.storage.local.set({ [STATS_KEY]: { last: entry, history } });
}

// --- Métricas consolidadas -----------------------------------------------------

async function getFullMetrics() {
  const tabs = await chrome.tabs.query({});
  const [systemMemory, systemCpu, proc] = await Promise.all([
    getSystemMemory(),
    getSystemCpu(),
    getBrowserProcessMetrics(tabs),
  ]);

  const tabsDetailed = await Promise.all(
    tabs.map(async (tab) => {
      const kind = await detectTabKind(tab);
      const m = proc.perTab.find((p) => p.tabId === tab.id) || {};
      return {
        id: tab.id,
        title: tab.title || '(sin título)',
        url: tab.url || '',
        domain: getDomain(tab.url),
        favIconUrl: tab.favIconUrl || '',
        active: !!tab.active,
        pinned: !!tab.pinned,
        audible: !!tab.audible,
        discarded: !!tab.discarded,
        kind,
        memoryBytes: m.memoryBytes || 0,
        memoryMB: bytesToMB(m.memoryBytes),
        cpu: m.cpu || 0,
        processId: m.processId ?? null,
      };
    })
  );

  return {
    ok: true,
    timestamp: Date.now(),
    systemMemory,
    systemCpu,
    processesAvailable: proc.available,
    browser: {
      totalMemoryBytes: proc.totalBrowserMemoryBytes,
      totalMemoryMB: bytesToMB(proc.totalBrowserMemoryBytes),
      totalCpu: proc.totalCpu,
      processCount: proc.processes.length,
    },
    processes: proc.processes.map((p) => ({
      id: p.id,
      osProcessId: p.osProcessId,
      type: p.type,
      cpu: p.cpu || 0,
      memoryBytes: p.privateMemory || 0,
      memoryMB: bytesToMB(p.privateMemory),
    })),
    sensors: SENSORS_UNAVAILABLE,
    tabs: tabsDetailed,
  };
}

// --- Mensajes ----------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true; // mantener el canal abierto para la respuesta asíncrona
});

async function handleMessage(msg) {
  switch (msg?.type) {
    case 'GET_METRICS':
      return getFullMetrics();

    case 'GET_SETTINGS':
      return { ok: true, settings: await loadSettings() };

    case 'SAVE_SETTINGS':
      await saveSettings({ ...DEFAULT_SETTINGS, ...msg.settings });
      return { ok: true };

    case 'OPTIMIZE_TAB': {
      const tab = await chrome.tabs.get(msg.tabId);
      const settings = await loadSettings();
      const result = await optimizeTab(tab, settings, { force: !!msg.force });
      await recordStats({
        type: 'tab',
        tabId: result.tabId,
        kind: result.kind,
        suspended: result.suspended,
        freedMB: result.freedMB,
        note: result.note,
        timestamp: Date.now(),
      });
      return { ok: true, result };
    }

    case 'OPTIMIZE_ALL': {
      const settings = await loadSettings();
      const summary = await optimizeAllTabs(settings);
      await recordStats({
        type: 'all',
        suspended: summary.suspended,
        freedMB: summary.freedMB,
        timestamp: Date.now(),
      });
      return { ok: true, summary };
    }

    case 'GET_STATS':
      return { ok: true, stats: await loadStats() };

    case 'OPEN_DASHBOARD':
      await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
      return { ok: true };

    default:
      return { ok: false, error: `Mensaje no reconocido: ${msg?.type}` };
  }
}

// --- Ciclo de vida -----------------------------------------------------------

chrome.runtime.onInstalled.addListener(async () => {
  await saveSettings({ ...DEFAULT_SETTINGS, ...(await loadSettings()) });
  await chrome.alarms.create(ALARM_ID, { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_ID, { periodInMinutes: 1 });
});

// Tarea periódica: auto-optimizar cuando la RAM del navegador supera el umbral.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_ID) return;
  const settings = await loadSettings();
  if (!settings.autoOptimize) return;

  const tabs = await chrome.tabs.query({});
  const proc = await getBrowserProcessMetrics(tabs);
  const browserMB = bytesToMB(proc.totalBrowserMemoryBytes);
  if (browserMB >= settings.memoryThresholdMB) {
    await optimizeAllTabs(settings);
  }
});

// Limpieza: si se cierra una pestaña, su estado de scroll/forms queda huérfano,
// pero el content script ya usa TTL (30 min) para auto-limpiarse, así que aquí
// solo registramos el cierre por si en el futuro se necesita reconciliar stats.
chrome.tabs.onRemoved.addListener((tabId) => {
  void tabId;
});
