// popup/popup.js
// Interfaz compacta del popup: tarjetas de métricas, lista de pestañas y acciones.
// Refresca con setInterval (con limpieza) y pausa el refresco al ocultar el popup
// para no consumir CPU ni crear fugas de memoria.

import { formatBytes, KIND_LABELS } from '../shared/utils.js';

const REFRESH_MS = 2500;

const els = {};
let timer = null;

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function setStatus(text) {
  els.lastResult.textContent = text || '';
  els.lastResult.title = text || '';
}

async function refresh() {
  try {
    const data = await send('GET_METRICS');
    if (!data?.ok) throw new Error(data?.error || 'Respuesta inválida');
    render(data);
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  }
}

function render(data) {
  els.ramBrowser.textContent = data.processesAvailable ? formatBytes(data.browser.totalMemoryBytes) : '—';
  els.ramSystem.textContent = formatBytes(data.systemMemory.used);
  els.cpuBrowser.textContent = data.processesAvailable ? `${Math.round(data.browser.totalCpu * 100)}%` : '—';

  const sensors = data.sensors;
  if (!sensors?.available || sensors.temperatureC == null) {
    els.sensors.textContent = 'No disponible';
    els.sensors.title = sensors?.reason || '';
  }

  renderTabs(data.tabs);
}

function renderTabs(tabs) {
  const sorted = [...tabs].sort((a, b) => b.memoryMB - a.memoryMB);
  els.tabsList.replaceChildren();
  for (const tab of sorted) {
    els.tabsList.appendChild(buildRow(tab));
  }
}

function buildRow(tab) {
  const li = document.createElement('li');
  li.className = 'tab-row';

  const fav = document.createElement('img');
  fav.className = 'favicon';
  if (tab.favIconUrl) fav.src = tab.favIconUrl;
  fav.addEventListener('error', () => { fav.style.visibility = 'hidden'; }, { once: true });

  const info = document.createElement('div');
  info.className = 'tab-info';
  const title = document.createElement('div');
  title.className = 'tab-title';
  title.textContent = tab.title;
  title.title = tab.title;
  const domain = document.createElement('div');
  domain.className = 'tab-domain';
  domain.textContent = tab.domain;
  info.append(title, domain);

  const badge = document.createElement('span');
  badge.className = `badge badge-${tab.kind}`;
  badge.textContent = KIND_LABELS[tab.kind] || tab.kind;

  const mem = document.createElement('div');
  mem.className = 'tab-mem';
  mem.textContent = tab.discarded ? 'Suspendida' : `${Math.round(tab.memoryMB)} MB`;
  mem.title = tab.discarded ? 'Pestaña descartada (sin proceso de render)' : `Proceso ${tab.processId ?? '—'}`;

  const actions = document.createElement('div');
  actions.className = 'tab-actions';

  if (tab.discarded) {
    const btn = document.createElement('button');
    btn.className = 'optimize-btn';
    btn.textContent = '—';
    btn.disabled = true;
    actions.appendChild(btn);
  } else if (tab.kind === 'video' || tab.kind === 'audio') {
    // Media: nunca suspender automáticamente. Botón "Reducir" (no destructivo)
    // y botón "Suspender" (forzado, con confirmación).
    const reduce = document.createElement('button');
    reduce.className = 'optimize-btn';
    reduce.textContent = 'Reducir';
    reduce.title = 'Liberar recursos sin detener la reproducción';
    reduce.addEventListener('click', () => optimizeOne(tab, false));

    const force = document.createElement('button');
    force.className = 'optimize-btn force';
    force.textContent = 'Suspender';
    force.title = 'Suspender pese al audio (detiene la reproducción)';
    force.addEventListener('click', () => {
      const ok = window.confirm('Esta pestaña reproduce media. ¿Suspenderla de todos modos?\nLa reproducción se detendrá.');
      if (ok) optimizeOne(tab, true);
    });

    actions.append(reduce, force);
  } else {
    const btn = document.createElement('button');
    btn.className = 'optimize-btn';
    btn.textContent = 'Optimizar';
    btn.title = 'Suspender pestaña (guarda scroll y formularios)';
    btn.addEventListener('click', () => optimizeOne(tab, false));
    actions.appendChild(btn);
  }

  li.append(fav, info, badge, mem, actions);
  return li;
}

async function optimizeOne(tab, force) {
  const res = await send('OPTIMIZE_TAB', { tabId: tab.id, force });
  if (res?.ok) {
    const r = res.result;
    setStatus(`${r.suspended ? 'Suspendida' : 'Recursos liberados'} · ${r.freedMB.toFixed(1)} MB liberados`);
    await refresh();
  } else {
    setStatus(`Error: ${res?.error || 'desconocido'}`);
  }
}

async function optimizeAll() {
  els.optimizeAll.disabled = true;
  els.optimizeAll.textContent = 'Optimizando…';
  try {
    const res = await send('OPTIMIZE_ALL');
    if (res?.ok) {
      setStatus(`${res.summary.suspended} suspendida(s) · ${res.summary.freedMB.toFixed(1)} MB liberados`);
      await refresh();
    } else {
      setStatus(`Error: ${res?.error || 'desconocido'}`);
    }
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
  els.openDashboard.addEventListener('click', () => send('OPEN_DASHBOARD'));
  els.openOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());

  // Limpieza del intervalo: al ocultarse o cerrarse el popup.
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
    cpuBrowser: document.getElementById('cpu-browser'),
    ramSystem: document.getElementById('ram-system'),
    sensors: document.getElementById('sensors'),
    tabsList: document.getElementById('tabs-list'),
    optimizeAll: document.getElementById('optimize-all'),
    lastResult: document.getElementById('last-result'),
    openDashboard: document.getElementById('open-dashboard'),
    openOptions: document.getElementById('open-options'),
  });
  wire();
  startLoop();
});
