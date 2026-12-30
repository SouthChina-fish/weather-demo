'use strict';

const weatherBasemap = (() => {
  const styleUrl = 'https://tiles.openfreemap.org/styles/positron';
  const timeout = 12000;
  const maxZoom = 13;
  // MapLibre's zoom zero is a 512 CSS pixel Web Mercator world.
  const scaleForZoom = zoom => 512 * 2 ** zoom / 360;
  const zoomForScale = pixelsPerDegree => Math.log2(pixelsPerDegree / scaleForZoom(0));
  const chineseName = ['coalesce', ['get', 'name:zh-Hans'], ['get', 'name:zh'],
    ['get', 'name'], ['get', 'name:nonlatin'], ['get', 'name_en'], ''];
  let rendererRequest;

  function loadRenderer() {
    if (window.maplibregl) return Promise.resolve(window.maplibregl);
    rendererRequest ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(() => finish(new Error('MapLibre timeout')), timeout);
      function finish(error) {
        clearTimeout(timer);
        script.remove();
        if (error) reject(error);
        else resolve(window.maplibregl);
      }
      script.src = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.16.0/dist/maplibre-gl.js';
      script.integrity = 'sha384-5uuCMpJARJvc0qchRj0Pde4DdOKngxlNuLm0fOVAnr3Pa7WpHN9/fnrwZVXomOGe';
      script.crossOrigin = 'anonymous';
      script.onload = () => finish();
      script.onerror = () => finish(new Error('MapLibre unavailable'));
      document.head.append(script);
    }).finally(() => {
      rendererRequest = undefined;
    });
    return rendererRequest;
  }

  async function loadStyle() {
    const response = await fetch(styleUrl, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error('Positron HTTP ' + response.status);
    const style = await response.json();
    style.projection = { type: 'mercator' };
    for (const layer of style.layers) {
      if (layer.id === 'water') {
        Object.assign(layer.paint, { 'fill-color': '#b4d4e3', 'fill-outline-color': '#739caf' });
      }
      if (layer.id === 'waterway') {
        Object.assign(layer.paint, { 'line-color': '#6898b0', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, .8, 13, 2] });
      }
      if (layer.type === 'line' && layer['source-layer'] === 'transportation' && /^(highway|tunnel_motorway)/.test(layer.id)) {
        if (layer.id.endsWith('_inner')) layer.paint['line-color'] = '#fff9eb';
        else if (layer.id.endsWith('_subtle')) layer.paint['line-color'] = '#a59885ad';
        else if (layer.id.endsWith('_casing')) layer.paint['line-color'] = '#a59885';
        else layer.paint['line-color'] = '#c0baad';
      }
      if (layer.type !== 'symbol' || !layer.layout?.['text-field']) continue;
      if (!['place', 'water_name', 'waterway', 'aerodrome_label'].includes(layer['source-layer'])
          && !layer.id.startsWith('highway-name-')) continue;
      layer.layout['text-field'] = chineseName;
      Object.assign(layer.paint ??= {}, {
        'text-color': layer['source-layer'].startsWith('water') ? '#204e67' : '#26363e',
        'text-halo-color': '#fff',
        'text-halo-width': 1.35,
      });
      if (layer.id === 'highway-name-major') layer.minzoom = 11.5;
    }
    return style;
  }

  function create(container, onStatus) {
    let camera;
    let vectorMap;
    let loading = false;

    function setView(lon, lat, pixelsPerDegree, resize = false) {
      camera = { center: [lon, lat], zoom: zoomForScale(pixelsPerDegree) };
      if (!vectorMap) return;
      if (resize) vectorMap.resize();
      vectorMap.jumpTo(camera);
    }

    async function load() {
      if (loading || vectorMap) return;
      loading = true;
      onStatus('loading');
      let timer;
      function fallback() {
        clearTimeout(timer);
        const failedMap = vectorMap;
        vectorMap = undefined;
        if (failedMap) failedMap.remove();
        else container.replaceChildren();
        loading = false;
        onStatus('fallback');
      }
      try {
        const [renderer, style] = await Promise.all([loadRenderer(), loadStyle()]);
        const candidate = vectorMap = new renderer.Map({
          container, style, ...camera, maxZoom, pitch: 0, bearing: 0, attributionControl: false,
          interactive: false, trackResize: false, renderWorldCopies: false,
          localIdeographFontFamily: 'PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif',
          fadeDuration: 0,
        });
        timer = setTimeout(fallback, timeout);
        const onError = () => queueMicrotask(() => {
          if (vectorMap === candidate) fallback();
        });
        candidate.on('error', onError);
        candidate.on('webglcontextlost', onError);
        candidate.once('idle', () => {
          if (vectorMap !== candidate) return;
          clearTimeout(timer);
          loading = false;
          onStatus('vector');
        });
      } catch {
        fallback();
      }
    }

    return { load, setView };
  }

  return { create, scaleForZoom, maxZoom };
})();
