// content/content-script.js
// Se ejecuta en páginas http/https (mundo aislado). Colabora con el service
// worker para: (1) detectar el tipo de contenido, (2) guardar/restaurar scroll y
// estado de formularios alrededor de la suspensión, y (3) liberar recursos
// secundarios en pestañas de media sin detener la reproducción.

(() => {
  'use strict';

  // Evita doble inyección si el manifiesto o scripting lo inyecta más de una vez.
  if (window.__tabOptimizerInjected) return;
  window.__tabOptimizerInjected = true;

  const STATE_PREFIX = 'TO_state_';
  const TTL_MS = 30 * 60 * 1000; // 30 minutos (coincide con stateTTLMinutes por defecto)
  const TEXT_THRESHOLD = 250; // longitud mínima de texto para considerar "texto"

  // --- Detección de tipo de contenido ----------------------------------------

  function detectContent() {
    const videos = Array.from(document.querySelectorAll('video'));
    const audios = Array.from(document.querySelectorAll('audio'));

    const playingVideo = videos.some(
      (v) => v.currentTime > 0 && !v.paused && !v.ended && v.readyState >= 2
    );
    const playingAudio = audios.some((a) => !a.paused && !a.ended && a.currentTime > 0);

    const host = location.hostname;
    const knownVideoHost = /(^|\.)(youtube\.com|youtu\.be|netflix\.com|twitch\.tv|vimeo\.com|dailymotion\.com)$/i.test(host);
    const hasPlayerMarkup = !!document.querySelector(
      '.html5-video-player, #movie_player, .video-stream, video'
    );

    const textLength = (document.body?.innerText || '').trim().length;

    // Clasificación por orden de prioridad.
    let kind = 'text';
    if (playingVideo) kind = 'video';
    else if (playingAudio) kind = 'audio';
    else if (knownVideoHost && videos.length > 0) kind = 'video';
    else if (videos.some((v) => v.readyState >= 2)) kind = 'video';
    else if (audios.length > 0 && textLength > TEXT_THRESHOLD) kind = 'mixed';
    else if (audios.length > 0) kind = 'audio';
    else if (hasPlayerMarkup && videos.length === 0) kind = 'mixed';
    else kind = 'text';

    return {
      kind,
      video: videos.length > 0,
      audio: audios.length > 0,
      playingVideo,
      playingAudio,
      textLength,
      host,
    };
  }

  // --- Guardado/restauración de scroll y formularios -------------------------

  function collectState() {
    const forms = [];
    const els = document.querySelectorAll('input, textarea, select');
    for (const el of els) {
      // No capturar datos sensibles ni campos sin valor útil.
      if (el.type === 'password' || el.type === 'file' || el.type === 'hidden' || el.type === 'submit' || el.type === 'button') continue;
      if (!el.name && el.tagName !== 'TEXTAREA') continue;

      let value = null;
      if (el.type === 'checkbox' || el.type === 'radio') value = el.checked;
      else value = el.value;

      // Solo guardar campos "sucios" (no vacíos / marcados) para no sobrescribir nada.
      if (value === null || value === '' || value === false) continue;
      forms.push({ name: el.name, type: el.type || el.tagName, tag: el.tagName, value });
    }
    return {
      url: location.href,
      scrollY: window.scrollY,
      scrollX: window.scrollX,
      forms,
      savedAt: Date.now(),
    };
  }

  async function saveState() {
    try {
      const state = collectState();
      await chrome.storage.session.set({ [STATE_PREFIX + encodeURIComponent(location.href)]: state });
      return true;
    } catch {
      return false;
    }
  }

  async function restoreState() {
    try {
      const key = STATE_PREFIX + encodeURIComponent(location.href);
      const data = await chrome.storage.session.get(key);
      const state = data[key];
      if (!state) return;

      // TTL: no restaurar estado demasiado antiguo.
      if (Date.now() - state.savedAt > TTL_MS) {
        await chrome.storage.session.remove(key);
        return;
      }

      window.scrollTo(state.scrollX || 0, state.scrollY || 0);

      for (const f of state.forms || []) {
        const el = findField(f);
        if (el && isEmpty(el)) applyValue(el, f.value);
      }

      await chrome.storage.session.remove(key); // restauración de un solo uso
    } catch {
      // Sin permiso de storage o página especial: ignorar.
    }
  }

  function findField(f) {
    if (!f.name) return null;
    if (f.tag === 'TEXTAREA') return document.querySelector(`textarea[name="${cssEscape(f.name)}"]`);
    const els = document.querySelectorAll(`[name="${cssEscape(f.name)}"]`);
    for (const el of els) {
      if ((el.type || el.tagName) === f.type || el.tagName === f.tag) return el;
    }
    return els[0] || null;
  }

  function cssEscape(s) {
    if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, '\\$&');
  }

  function isEmpty(el) {
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked === false;
    return el.value === '';
  }

  function applyValue(el, value) {
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!value;
    else el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // --- Liberación de recursos secundarios (no destructivo) -------------------

  function reduceResources() {
    let animationsPaused = 0;
    try {
      const anims = document.getAnimations ? document.getAnimations() : [];
      for (const anim of anims) {
        anim.pause();
        animationsPaused += 1;
      }
    } catch {
      // Animaciones no disponibles en este contexto.
    }

    // Pausar <video> que NO esté reproduciéndose (mantener intacto el principal).
    let pausedVideos = 0;
    for (const v of document.querySelectorAll('video')) {
      if (!v.paused && v.currentTime > 0) continue;
      try { v.pause(); pausedVideos += 1; } catch { /* ignorar */ }
    }

    // Descargar imágenes "eager" a lazy+async para reducir picos de memoria.
    for (const img of document.querySelectorAll('img[loading="eager"]')) {
      img.loading = 'lazy';
      img.decoding = 'async';
    }

    return { reduced: true, animationsPaused, pausedVideos };
  }

  // --- Mensajes --------------------------------------------------------------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg?.type) {
      case 'DETECT_CONTENT':
        sendResponse(detectContent());
        return false;

      case 'PREPARE_SUSPEND':
        saveState().then((saved) => sendResponse({ saved }));
        return true; // respuesta asíncrona

      case 'REDUCE_RESOURCES':
        sendResponse(reduceResources());
        return false;

      default:
        sendResponse(null);
        return false;
    }
  });

  // Restaurar estado al (re)cargar la página, p. ej. tras reactivar una pestaña descartada.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(restoreState, 50), { once: true });
  } else {
    setTimeout(restoreState, 50);
  }
})();
