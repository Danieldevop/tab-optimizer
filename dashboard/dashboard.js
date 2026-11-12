// dashboard/dashboard.js
// Dashboard a pantalla completa: métricas de sistema/navegador, pestañas ordenables
// y desglose por proceso. Refresca con setInterval (con limpieza) y pausa el
// refresco cuando la pestaña no es visible.

import { formatBytes, KIND_LABELS } from '../shared/utils.js';

const REFRESH_MS = 2500;

const els = {};
let timer = null;
let cachedTabs = [];
let sortKey = 'memoryMB';
let sortDir = -1; // -1 = descendente

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

async function refresh() {
  try {
    const [data, stats] = await Promise.all([send('GET_METRICS'), send('GET_STATS')]);
    if (!data?.ok) throw new Error(data?.error || 'Respuesta inválida');
    cachedTabs = data.tabs || [];
    render(data, stats?.stats || {});
  } catch (e) {
    els.lastFreed.textContent = `Error: ${e.message}`;
  }
}

function render(data, stats) {
  els.ramBrowser.textContent = data.processesAvailable ? formatBytes(data.browser.totalMemoryBytes) : '—';
  els.processCount.textContent = data.processesAvailable ? `${data.browser.processCount} procesos` : 'Procesos no disponibles';
  els.cpuBrowser.textContent = data.processesAvailable ? `${Math.round(data.browser.totalCpu * 100)}%` : '—';
  els.cpuSystem.textContent = `${Math.round(data.systemCpu.usage * 100)}% · ${data.systemCpu.numOfProcessors} núcleos`;
  els.ramSystem.textContent = formatBytes(data.systemMemory.used);
  els.ramSystemSub.textContent = `de ${formatBytes(data.systemMemory.capacity)}`;

  const sensors = data.sensors;
  if (!sensors?.available) {
    els.temp.textContent = 'No disponible';
    els.fan.textContent = 'No disponible';
    els.sensorNote.textContent = sensors?.reason || '';
  }

  // Estadísticas de la última optimización.
  const last = stats.last;
  if (last) {
    els.lastFreed.textContent = `${last.freedMB.toFixed(1)} MB liberados`;
    els.lastSuspended.textContent = `${last.suspended} pestaña(s) suspendida(s) · ${new Date(last.timestamp).toLocaleTimeString()}`;
  }

  renderTabs();
  renderProcesses(data.processes || []);
}

function renderTabs() {
  const sorted = [...cachedTabs].sort((a, b) => {
    const av = a[sortKey] ?? 0;
    const bv = b[sortKey] ?? 0;
    if (typeof av === 'string') return sortDir * av.localeCompare(bv);
    return sortDir * (av - bv);
  });

  els.tabsBody.replaceChildren();
  for (const tab of sorted) {
    const tr = document.createElement('tr');

    const title = document.createElement('td');
    title.className = 'cell-title';
    const fav = document.createElement('img');
    fav.className = 'favicon';
    if (tab.favIconUrl) fav.src = tab.favIconUrl;
    fav.addEventListener('error', () => { fav.style.visibility = 'hidden'; }, { once: true });
    title.append(fav, document.createTextNode(tab.title));
    title.title = tab.title;

    const domain = document.createElement('td');
    domain.textContent = tab.domain;

    const kind = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge badge-${tab.kind}`;
    badge.textContent = KIND_LABELS[tab.kind] || tab.kind;
    kind.appendChild(badge);

    const cpu = document.createElement('td');
    cpu.textContent = tab.discarded ? '—' : `${Math.round(tab.cpu * 100)}%`;

    const mem = document.createElement('td');
    mem.textContent = tab.discarded ? 'Suspendida' : `${Math.round(tab.memoryMB)} MB`;

    const action = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'row-actions';

    if (tab.discarded) {
      const b = document.createElement('button');
      b.className = 'btn-sm';
      b.textContent = '—';
      b.disabled = true;
      actions.appendChild(b);
    } else if (tab.kind === 'video' || tab.kind === 'audio') {
      const reduce = document.createElement('button');
      reduce.className = 'btn-sm';
      reduce.textContent = 'Reducir';
      reduce.addEventListener('click', () => optimizeOne(tab, false));

      const force = document.createElement('button');
      force.className = 'btn-sm force';
      force.textContent = 'Suspender';
      force.addEventListener('click', () => {
        if (window.confirm('¿Suspender esta pestaña de media? La reproducción se detendrá.')) optimizeOne(tab, true);
      });

      actions.append(reduce, force);
    } else {
      const b = document.createElement('button');
      b.className = 'btn-sm';
      b.textContent = 'Optimizar';
      b.addEventListener('click', () => optimizeOne(tab, false));
      actions.appendChild(b);
    }
    action.appendChild(actions);

    tr.append(title, domain, kind, cpu, mem, action);
    els.tabsBody.appendChild(tr);
  }
}

function renderProcesses(processes) {
  els.processesBody.replaceChildren();
  if (!processes.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.textContent = 'API chrome.processes no disponible en esta plataforma.';
    tr.appendChild(td);
    els.processesBody.appendChild(tr);
    return;
  }
  const sorted = [...processes].sort((a, b) => b.memoryMB - a.memoryMB);
  for (const p of sorted) {
    const tr = document.createElement('tr');
    const id = document.createElement('td');
    id.textContent = String(p.id ?? '—');
    const type = document.createElement('td');
    type.textContent = p.type || 'other';
    const cpu = document.createElement('td');
    cpu.textContent = `${Math.round((p.cpu || 0) * 100)}%`;
    const mem = document.createElement('td');
    mem.textContent = formatBytes(p.memoryBytes);
    tr.append(id, type, cpu, mem);
    els.processesBody.appendChild(tr);
  }
}

async function optimizeOne(tab, force) {
  const res = await send('OPTIMIZE_TAB', { tabId: tab.id, force });
  if (res?.ok) await refresh();
}

async function optimizeAll() {
  els.optimizeAll.disabled = true;
  els.optimizeAll.textContent = 'Optimizando…';
  try {
    await send('OPTIMIZE_ALL');
    await refresh();
  } finally {
    els.optimizeAll.disabled = false;
    els.optimizeAll.textContent = 'Optimizar todo';
  }
}

function startLoop() {
  refresh();
  timer = setInterval(refresh, REFRESH_MS);
}

function stopLoop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function wire() {
  els.optimizeAll.addEventListener('click', optimizeAll);
  els.openOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());

  // Ordenación por cabeceras.
  document.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (sortKey === key) {
        sortDir = -sortDir;
      } else {
        sortKey = key;
        sortDir = -1;
      }
      renderTabs();
    });
  });

  // Limpieza del intervalo.
  window.addEventListener('pagehide', stopLoop);
  window.addEventListener('unload', stopLoop);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') startLoop();
    else stopLoop();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  Object.assign(els, {
    ramBrowser: document.getElementById('ram-browser'),
    processCount: document.getElementById('process-count'),
    cpuBrowser: document.getElementById('cpu-browser'),
    cpuSystem: document.getElementById('cpu-system'),
    ramSystem: document.getElementById('ram-system'),
    ramSystemSub: document.getElementById('ram-system-sub'),
    temp: document.getElementById('temp'),
    fan: document.getElementById('fan'),
    sensorNote: document.getElementById('sensor-note'),
    lastFreed: document.getElementById('last-freed'),
    lastSuspended: document.getElementById('last-suspended'),
    tabsBody: document.getElementById('tabs-body'),
    processesBody: document.getElementById('processes-body'),
    optimizeAll: document.getElementById('optimize-all'),
    openOptions: document.getElementById('open-options'),
  });
  wire();
  startLoop();
});
