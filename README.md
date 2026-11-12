# Tab Optimizer

Extensión de navegador (Manifest V3, compatible con Brave/Chrome) que **reduce el consumo de RAM** de las pestañas abiertas y muestra **métricas de rendimiento** en un dashboard en tiempo real.

> **Ruta elegida para temperatura/ventilador: (b) degradación elegante.**
> Una extensión de navegador **no puede** leer la temperatura de la CPU ni la velocidad del ventilador directamente. Esta versión muestra **RAM y CPU** a través de `chrome.system.memory`, `chrome.system.cpu` y `chrome.processes`, e indica **"No disponible"** para temperatura y ventilador. La limitación está documentada en la interfaz y al final de este README.

---

## Estructura de archivos

```
tab-optimizer/
├── manifest.json
├── background/
│   └── service-worker.js      # Service worker (module): métricas, optimización, alarms, mensajes
├── content/
│   └── content-script.js      # Detección de tipo, guardar/restaurar scroll+forms, reducir recursos
├── shared/
│   ├── utils.js               # Utilidades puras (formatBytes, getDomain, callAsync, ...)
│   ├── metrics.js             # chrome.system.memory/cpu + chrome.processes
│   └── optimizer.js           # Clasificación y estrategias de optimización
├── popup/
│   ├── popup.html|css|js      # Interfaz compacta (tarjetas + lista + optimizar)
├── dashboard/
│   ├── dashboard.html|css|js  # Vista completa (procesos, tabla ordenable, antes/después)
├── options/
│   ├── options.html|css|js    # Preferencias (umbrales, exclusiones, modos)
├── icons/
│   ├── icon16|32|48|128.png   # Iconos placeholder
└── README.md
```

---

## Requisitos

- **Brave** o **Chrome/Chromium** con soporte de Manifest V3 (Brave 1.50+, Chrome 114+).
- Permisos usados (los mínimos para las funciones pedidas):

| Permiso | Motivo |
|---|---|
| `tabs` | Leer título/URL/estado `audible`/`discarded` y suspender pestañas |
| `system.memory` | RAM del sistema |
| `system.cpu` | CPU del sistema |
| `processes` | RAM/CPU por proceso y por pestaña (`chrome.processes`) |
| `scripting` | Inyección programática de content scripts (reservada) |
| `storage` | Preferencias y estado de scroll/formularios |
| `alarms` | Tarea periódica de auto-optimización |
| `notifications` | Notificación "X MB liberados" (añadido para el requisito 3) |

- **Host permissions** `http://*/*` y `https://*/*`: necesarias para que el content script pueda inspeccionar el DOM de las pestañas (detección de video/audio/texto). No se puede detectar el tipo de contenido de *todas* las pestañas sin acceso al DOM.

---

## Instalación en Brave

1. Abre `brave://extensions` (o `chrome://extensions`).
2. Activa el **Modo de desarrollador** (interruptor arriba a la derecha).
3. Pulsa **"Cargar descomprimida"** (Load unpacked).
4. Selecciona la carpeta `tab-optimizer/`.
5. Fija el icono de la extensión y abre el **popup**; el botón **Dashboard** abre la vista completa.

No requiere compilación: los archivos JS son módulos ES servidos directamente por la extensión.

---

## Uso

- **Popup**: tarjetas de RAM/CPU del navegador y del sistema, temperatura/ventilador ("No disponible"), lista de pestañas ordenada por RAM con favicon, título, dominio y badge de tipo (video/audio/texto/mixto).
  - **"Optimizar todo"**: suspende todas las pestañas elegibles (texto/mixto) y reduce recursos en media.
  - **Por pestaña**: texto/mixto → "Optimizar" (suspende); video/audio → "Reducir" (no destructivo) y "Suspender" (forzado, con confirmación).
- **Dashboard**: vista completa con desglose por proceso y tabla de pestañas ordenable por cabeceras.
- **Opciones**: umbral de RAM, auto-optimización, exclusiones por dominio, modo, notificaciones y la opción (desaconsejada) de suspender media.

---

## Decisiones de diseño

1. **Suspensión moderna.** Se prefiere `chrome.tabs.update({ discarded: true })`; `chrome.tabs.discard` queda solo como fallback.
2. **Nunca tocar la pestaña activa** ni los dominios excluidos.
3. **Media (video/audio) nunca se suspende automáticamente.** Solo se aplica "reducir recursos" no destructivo (pausar animaciones CSS, pausar `<video>` inactivos, `loading=lazy` en imágenes). La suspensión de media es una acción manual explícita.
4. **Texto → suspensión agresiva** con guardado previo de scroll y formularios (campo a campo, excluyendo `password`/`file`/`hidden`) para restaurarlos al reactivar.
5. **Sin fugas de memoria en el refresco**: `setInterval` con `clearInterval` en `pagehide`/`unload` y pausa vía `visibilitychange`.
6. **Service worker sin estado**: todo se persiste en `chrome.storage` (preferencias y stats) y `chrome.storage.session` (estado transitorio de scroll/formularios con TTL de 30 min).
7. **Métricas por pestaña = proceso renderer.** La RAM "por pestaña" es la del proceso al que está asociada (`chrome.processes.getProcessIdForTab`). Varias pestañas pueden compartir proceso, por lo que el valor es una aproximación (ver Limitaciones).
8. **Temperatura/ventilador**: ruta (b) degradación elegante, con un campo `SENSORS_UNAVAILABLE` centralizado para poder conectar un host de Native Messaging en el futuro.

---

## Limitaciones conocidas

- **Temperatura de CPU y velocidad de ventilador no disponibles.** Requieren un host de Native Messaging (psutil/lm-sensors/WMI). Ver "Upgrade path" más abajo.
- **`chrome.processes` es una API experimental** y puede estar limitada o deshabilitada en algunas plataformas/compilaciones. Si no está disponible, la extensión degrada a RAM/CPU del sistema y muestra "—" en el desglose por pestaña.
- **RAM por pestaña aproximada**: se mide por proceso de render. Tabs que comparten proceso muestran la misma cifra.
- **`chrome.alarms` tiene un mínimo de ~1 minuto**, por lo que el refresco en tiempo real (2–3 s) se hace en el cliente (popup/dashboard); la alarma solo se usa para la auto-optimización en segundo plano.
- **La restauración de formularios es conservadora**: solo rellena campos vacíos y aplica un TTL de 30 min, para no sobrescribir cambios del usuario ni datos obsoletos. No restaura estado de aplicaciones SPA complejas ni `contenteditable`.
- **Páginas internas** (`chrome://`, `about:`, Web Store, `file://`) no admiten content scripts; se clasifican por heurística (`audible`/URL) y no se les puede guardar estado.
- **La métrica de CPU** de `chrome.processes` es una fracción de un núcleo; el dashboard la muestra como porcentaje de núcleo (multiplicando por 100), no normalizada al total de núcleos.

---

## Upgrade path (ruta (a): Native Messaging, no incluida)

Para añadir temperatura/ventilador en el futuro, se necesita:

1. Un **host nativo** (Python/Node) que lea sensores con `psutil`/`lm-sensors`/WMI y exponga JSON por stdin/stdout.
2. Un **manifest del host** registrado por SO:
   - Windows: `HKLM\SOFTWARE\Google\Chrome\NativeMessagingHosts\<id>.json`
   - Linux: `~/.config/google-chrome/NativeMessagingHosts/<id>.json`
   - macOS: `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/<id>.json`
3. El permiso `nativeMessaging` en el `manifest.json` y llamadas a `chrome.runtime.connectNative`.

El punto de integración ya está preparado: sustituir `SENSORS_UNAVAILABLE` en `shared/metrics.js` por el resultado de `connectNative`.

---

## Trade-offs

### Por qué suspender video/audio es contraproducente

Suspender (descartar) una pestaña que reproduce media es **destructivo e inútil**:

1. **Rompe la reproducción y pierde estado.** `discarded:true` descarga la página: el `<video>`/`<audio>` se detiene, se pierde el punto de reproducción, el buffer y, en plataformas DRM (Netflix/Spotify), la sesión puede invalidarse. El usuario pierde el contenido que estaba consumiendo.
2. **El ahorro de RAM es engañoso.** Una pestaña de video usa mucha RAM *porque está reproduciendo*: el buffer de vídeo, el decodificador y el compositor GPU son necesarios para la tarea activa. Suspenderla "libera" memoria que en realidad era **útil y solicitada por el usuario**; no es RAM ociosa.
3. **Coste de recuperación alto.** Reactivar la pestaña obliga a recargar la página y re-bufferizar el vídeo, gastando CPU/red/RAM de nuevo — a menudo más de lo que se ahorró.
4. **Mala experiencia.** Interrumpir el audio de fondo (música, podcasts, reuniones) es exactamente lo que un "optimizador" debería evitar.

**Qué se hace en su lugar:**

- **Nunca suspender** media de forma automática.
- **Reducción no destructiva**: pausar animaciones CSS (Web Animations API), pausar `<video>` que no está reproduciéndose, y convertir imágenes `eager` a `lazy`+`async`. Esto libera recursos secundarios **sin** tocar la reproducción activa.
- La suspensión de media queda como **acción manual explícita** ("Suspender pese al audio"), con confirmación, para los casos en que el usuario prefiera liberar memoria a costa de detener la reproducción.

### Por qué la RAM "por pestaña" es aproximada

Chromium agrupa varias pestañas en un mismo proceso de render (process-per-site). Medir la memoria por proceso es preciso a nivel de proceso, pero asignarla a una pestaña concreta es una estimación. Es suficiente para *comparar* pestañas y detectar el efecto de la suspensión (una pestaña descartada deja de tener proceso y su RAM pasa a ~0), pero no debe leerse como un contador exacto de bytes por pestaña.

### Por qué el refresco se hace en el cliente y no en el service worker

Un `setInterval` en el service worker no es fiable (MV3 puede suspender el worker) y `chrome.alarms` no baja de ~1 minuto. El refresco de 2–3 s vive en el popup/dashboard, que además **pausa el intervalo cuando la vista no es visible**, evitando consumo de CPU en segundo plano y fugas de memoria.
