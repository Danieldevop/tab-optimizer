// shared/metrics.js
// Recolección de métricas de sistema y del navegador usando chrome.system.* y
// chrome.processes. Pensado para ejecutarse en el service worker.

import { callAsync, sum } from './utils.js';

/**
 * Sensores de hardware (temperatura de CPU y velocidad de ventilador).
 * DECISIÓN DE DISEÑO (ruta b): una extensión de navegador NO puede leer estos
 * sensores. Mostramos "No disponible" de forma elegante y documentamos que la
 * solución completa requiere un host de Native Messaging (no incluido).
 */
export const SENSORS_UNAVAILABLE = {
  available: false,
  temperatureC: null,
  fanSpeedRPM: null,
  reason: 'Una extensión de navegador no puede leer sensores de hardware. Se requiere un host de Native Messaging (psutil/lm-sensors/WMI) para temperatura y ventilador.',
};

/** Memoria RAM del sistema (total del equipo, no solo del navegador). */
export async function getSystemMemory() {
  try {
    const info = await callAsync(chrome.system.memory.getInfo);
    const capacity = info.capacity || 0;
    const available = info.availableCapacity || 0;
    return { capacity, available, used: Math.max(0, capacity - available) };
  } catch (e) {
    return { capacity: 0, available: 0, used: 0, error: e.message };
  }
}

/** Uso de CPU del sistema: fracción 0..1 promedio por núcleo, y nº de núcleos. */
export async function getSystemCpu() {
  try {
    const info = await callAsync(chrome.system.cpu.getInfo);
    const procs = info.processors || [];
    const usage = procs.length
      ? sum(procs.map((p) => (p.usage?.user || 0) + (p.usage?.kernel || 0))) / procs.length
      : 0;
    return {
      usage,
      numOfProcessors: info.numOfProcessors || procs.length || 0,
      modelName: info.modelName || '',
    };
  } catch (e) {
    return { usage: 0, numOfProcessors: 0, modelName: '', error: e.message };
  }
}

/** Lista de procesos del navegador (o {available:false} si la API no está disponible). */
export async function getProcessesInfo() {
  try {
    const processes = await callAsync(chrome.processes.getProcessInfo, []);
    return { available: true, processes };
  } catch {
    return { available: false, processes: [] };
  }
}

/** Id de proceso (chrome.processes) asociado a una pestaña; null si no hay proceso. */
export async function getProcessIdForTab(tabId) {
  try {
    const pid = await callAsync(chrome.processes.getProcessIdForTab, tabId);
    return pid == null || pid === -1 ? null : pid;
  } catch {
    return null;
  }
}

/**
 * Métricas agregadas de los procesos del navegador y mapeo tabId -> proceso.
 * Nota: chrome.processes.privateMemory se expresa en bytes.
 */
export async function getBrowserProcessMetrics(tabs) {
  const { available, processes } = await getProcessesInfo();

  if (!available) {
    return {
      available: false,
      processes: [],
      byId: new Map(),
      totalBrowserMemoryBytes: 0,
      totalCpu: 0,
      perTab: tabs.map((t) => ({ tabId: t.id, processId: null, memoryBytes: 0, cpu: 0, jsMemoryBytes: 0 })),
    };
  }

  const byId = new Map(processes.map((p) => [p.id, p]));
  const totalBrowserMemoryBytes = sum(processes.map((p) => p.privateMemory));
  const totalCpu = sum(processes.map((p) => p.cpu));

  const perTab = await Promise.all(
    tabs.map(async (tab) => {
      const processId = await getProcessIdForTab(tab.id);
      const proc = processId != null ? byId.get(processId) : null;
      return {
        tabId: tab.id,
        processId,
        memoryBytes: proc?.privateMemory ?? 0,
        cpu: proc?.cpu ?? 0,
        jsMemoryBytes: proc?.jsMemoryAllocated ?? 0,
      };
    })
  );

  return { available: true, processes, byId, totalBrowserMemoryBytes, totalCpu, perTab };
}
