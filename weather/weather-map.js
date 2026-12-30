'use strict';

(() => {
  const { forecastUrl, popularCities, format, locationLabel, conditionFor, weekdays,
    fetchJson, fetchLocationWeather, localCities, searchCities } = weatherData;
  const byId = id => document.getElementById(id);
  const canvas = byId('map-canvas');
  const ctx = canvas.getContext('2d');
  const particleCanvas = byId('wind-particles');
  const particleCtx = particleCanvas.getContext('2d');
  const map = canvas.parentElement;
  const basemap = weatherBasemap.create(byId('basemap'), updateBasemapStatus);
  const forecastTexture = document.createElement('canvas');
  const textureContext = forecastTexture.getContext('2d');
  let textureSignature = null;
  const timeline = byId('timeline');
  const layers = {
    wind: {
      label: '10 米风速与风向', unit: 'km/h', key: 'wind_speed_10m',
      stops: [0, 10, 20, 35, 50], colors: ['#c7dded', '#76bbd5', '#379f91', '#e4b25a', '#bc514f'],
      detail: '箭头指向吹去的方向，读数为来向（°）。',
    },
    temperature: {
      label: '2 米气温', unit: '°C', key: 'temperature_2m',
      stops: [-20, -5, 10, 25, 35], colors: ['#514e9b', '#5f9dd0', '#a6d9c8', '#efc56c', '#dc6954'],
      detail: '低于 −20 °C 沿用最左色阶。',
    },
    precipitation: {
      label: '前一小时累计降水', unit: 'mm', key: 'precipitation',
      stops: [0, .1, 1, 4, 10], colors: ['#dbe8ef', '#b2def0', '#5cadd4', '#4478bd', '#6343a6'],
      detail: '含雨、阵雨和雪的水当量。',
    },
    cloud: {
      label: '总云量', unit: '%', key: 'cloud_cover',
      stops: [0, 20, 40, 60, 80], colors: ['#deedf3', '#bad9e4', '#8cb8ca', '#688ca6', '#465c7e'],
      detail: '各高度云层的总覆盖率。',
    },
    pressure: {
      label: '海平面气压', unit: 'hPa', key: 'pressure_msl',
      stops: [980, 995, 1010, 1025, 1040], colors: ['#675d9c', '#78a9d4', '#9dd6c0', '#e8cf75', '#bf694f'],
      detail: '低于 980 hPa 沿用最左色阶。',
    },
    humidity: {
      label: '2 米相对湿度', unit: '%', key: 'relative_humidity_2m',
      stops: [0, 20, 40, 60, 80], colors: ['#eac184', '#e6dc9f', '#badab4', '#65bcad', '#287f99'],
      detail: '空气中的相对湿度。',
    },
  };
  const bounds = { west: 70, east: 140, south: 15, north: 55 };
  const center = { lon: 105, lat: 35 };
  const radarBounds = { west: 115, east: 126.5, south: 18, north: 29 };
  const hour = 3600000;
  const fields = [...Object.values(layers).map(layer => layer.key), 'wind_direction_10m'];
  const sampleSteps = [.12, .18, .25, .36, .5, .75, 1, 1.5, 2, 3, 4, 6, 8, 12];
  const maxVisiblePoints = 450;
  const requestChunkSize = 100;
  const maxCachedPoints = 3600;
  const cacheMaxAge = 55 * 60 * 1000;
  const gridBatchMinInterval = 1200;
  const gridBackoffBase = 15000;
  const gridCache = new Map();
  const observationTileCache = new Map();
  // Empty radar cells use a one-pixel transparent GIF, despite the .webp URL.
  const emptyRadarTile = document.createElement('canvas');
  emptyRadarTile.width = 1;
  emptyRadarTile.height = 1;
  const observationTileLimit = 240;
  const observationLoadLimit = 4;
  const observationFailureAge = 60000;
  const observationScrubDelay = 180;
  const observationReplayFrames = 12;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const observationConfig = {
    satellite: {
      channel: 'truecolor', style: 'normal', minZoom: 0, maxZoom: 11, interval: 1200,
      listPath: '/api/v2/tiles/satellite/truecolor/list',
      listHosts: ['https://api.core-tnn1.exptech.dev', 'https://api.core-tyo1.exptech.dev'],
      tileHosts: ['https://static.core-tnn1.exptech.dev', 'https://static.core-tyo1.exptech.dev'],
      coverage: 'Himawari-9 可见地球圆盘，真彩色仅白天有影像',
    },
    radar: {
      minZoom: 3, maxZoom: 12, interval: 1200,
      listPath: '/api/v2/tiles/radar/list',
      listHosts: ['https://api.core.exptech.dev', 'https://api.core-tnn1.exptech.dev', 'https://api.core-tyo1.exptech.dev'],
      tileHosts: ['https://static.core-tnn1.exptech.dev', 'https://static.core-tyo1.exptech.dev'],
      coverage: '115–126.5°E、18–29°N',
    },
  };
  function createObservation(opacity) {
    return { enabled: false, opacity, times: [], timeIndex: 0, loading: false, error: '',
      listError: '', requestCount: 0, tileHosts: [], listCheckedAt: 0, refreshTimer: 0,
      visibleTiles: [], tileLoads: new Map(), tileTimer: 0, playing: false, playTimer: 0, nextFrame: null };
  }
  const state = {
    rings: null, visibleSamples: [], desiredSamples: [], sampleStep: sampleSteps.at(-1),
    times: [], timeIndex: 0, activeLayers: new Set(['wind']), place: popularCities[0],
    view: { ...center, zoom: 1 }, width: 1, height: 1, animation: 0,
    particles: [], particleAnimation: 0, particleEnabled: true, particleLastFrame: 0,
    gridRequestCount: 0, gridLoading: false, gridRequest: null, gridRefreshQueued: false,
    gridLastBatchAt: 0, gridBackoffUntil: 0, gridBackoffCount: 0,
    gridRefreshTimer: 0, gridFreshnessTimer: 0, gridMessage: '', gridRequestInfo: null,
    observationTilesTimer: 0,
    observations: { satellite: createObservation(.65), radar: createObservation(.75) },
  };
  const chinaTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const inBounds = ({ lon, lat }) => lon >= bounds.west && lon <= bounds.east && lat >= bounds.south && lat <= bounds.north;
  const mercatorDegrees = lat => Math.log(Math.tan(Math.PI / 4 + clamp(lat, -85.05112878, 85.05112878) * Math.PI / 360)) * 180 / Math.PI;
  const inverseMercator = value => (2 * Math.atan(Math.exp(value * Math.PI / 180)) - Math.PI / 2) * 180 / Math.PI;

  function coordsLabel({ lon, lat }) {
    return Math.abs(lat).toFixed(2) + '°' + (lat < 0 ? 'S' : 'N')
      + ' · ' + Math.abs(lon).toFixed(2) + '°' + (lon < 0 ? 'W' : 'E');
  }

  const baseScale = () => Math.min(state.width / 76, state.height / 58);
  const scale = () => baseScale() * state.view.zoom;
  const zoomLimit = () => weatherBasemap.scaleForZoom(weatherBasemap.maxZoom) / baseScale();

  function project(lon, lat) {
    const factor = scale();
    return { x: state.width / 2 + (lon - state.view.lon) * factor,
      y: state.height / 2 - (mercatorDegrees(lat) - mercatorDegrees(state.view.lat)) * factor };
  }

  function unproject(x, y) {
    const factor = scale();
    return { lon: state.view.lon + (x - state.width / 2) / factor,
      lat: inverseMercator(mercatorDegrees(state.view.lat) - (y - state.height / 2) / factor) };
  }

  function moveView(lon, lat) {
    state.view.lon = clamp(lon, bounds.west, bounds.east);
    state.view.lat = clamp(lat, bounds.south, bounds.north);
    basemap.setView(state.view.lon, state.view.lat, scale());
    scheduleDraw();
    scheduleGridRefresh();
    scheduleObservationTileRefresh();
  }

  function scheduleObservationTileRefresh() {
    clearTimeout(state.observationTilesTimer);
    state.observationTilesTimer = setTimeout(() => {
      state.observationTilesTimer = 0;
      refreshObservationTiles('satellite');
      refreshObservationTiles('radar');
    }, 250);
  }

  function zoomAt(multiplier, x = state.width / 2, y = state.height / 2) {
    const anchor = unproject(x, y);
    state.view.zoom = clamp(state.view.zoom * multiplier, .8, zoomLimit());
    const after = unproject(x, y);
    moveView(state.view.lon + anchor.lon - after.lon,
      inverseMercator(mercatorDegrees(state.view.lat) + mercatorDegrees(anchor.lat) - mercatorDegrees(after.lat)));
  }

  function valueAt(sample, key) {
    const validTime = state.times[state.timeIndex];
    const record = sample?.record;
    if (!record || !Number.isFinite(validTime)) return undefined;
    const index = Math.round((validTime - record.startMs) / hour);
    if (index < 0 || index >= record.hourly.time.length) return undefined;
    return record.hourly[key]?.[index];
  }

  for (const layer of Object.values(layers)) {
    layer.rgb = layer.colors.map(color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16)));
  }

  function colorAt(value, layer) {
    const right = layer.stops.findIndex(stop => stop > value);
    if (right < 0) return layer.rgb.at(-1);
    if (right === 0) return layer.rgb[0];
    const left = right - 1;
    const fraction = (value - layer.stops[left]) / (layer.stops[right] - layer.stops[left]);
    return layer.rgb[left].map((channel, index) => channel + fraction * (layer.rgb[right][index] - channel));
  }

  function scheduleDraw() {
    if (state.animation) return;
    state.animation = requestAnimationFrame(() => {
      state.animation = 0;
      draw();
    });
  }

  function landPath() {
    const path = new Path2D();
    for (const ring of state.rings ?? []) {
      const first = project(...ring[0]);
      path.moveTo(first.x, first.y);
      for (const coords of ring.slice(1)) {
        const { x, y } = project(...coords);
        path.lineTo(x, y);
      }
      path.closePath();
    }
    return path;
  }

  function drawGraticule() {
    ctx.strokeStyle = '#264e6040';
    ctx.fillStyle = '#2c5467';
    ctx.font = '11px sans-serif';
    for (let lon = 60; lon <= 150; lon += 10) {
      const { x } = project(lon, center.lat);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, state.height);
      ctx.stroke();
      ctx.fillText(lon + '°E', x + 3, state.height - 5);
    }
    for (let lat = 10; lat <= 60; lat += 10) {
      const { y } = project(center.lon, lat);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(state.width, y);
      ctx.stroke();
      ctx.fillText(lat + '°N', 5, y - 3);
    }
  }

  function tileYForLatitude(latitude, zoom) {
    const count = 2 ** zoom;
    const radians = clamp(latitude, -85.05112878, 85.05112878) * Math.PI / 180;
    return clamp(Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * count), 0, count - 1);
  }

  function tileGeography(x, y, zoom) {
    const count = 2 ** zoom;
    return {
      west: x / count * 360 - 180,
      east: (x + 1) / count * 360 - 180,
      north: inverseMercator(180 - y / count * 360),
      south: inverseMercator(180 - (y + 1) / count * 360),
    };
  }

  function visibleObservationTiles(name, time) {
    if (time === undefined) return [];
    const config = observationConfig[name];
    const area = visibleBounds();
    if (name === 'radar') {
      area.west = Math.max(area.west, radarBounds.west);
      area.east = Math.min(area.east, radarBounds.east);
      area.south = Math.max(area.south, radarBounds.south);
      area.north = Math.min(area.north, radarBounds.north);
    }
    if (area.east <= area.west || area.north <= area.south) return [];
    const zoom = clamp(Math.round(Math.log2(360 * scale() / 256)), config.minZoom, config.maxZoom);
    const count = 2 ** zoom;
    const firstX = clamp(Math.floor((area.west + 180) / 360 * count), 0, count - 1);
    const lastX = clamp(Math.floor((area.east + 180) / 360 * count), 0, count - 1);
    const firstY = tileYForLatitude(area.north, zoom);
    const lastY = tileYForLatitude(area.south, zoom);
    const tiles = [];
    for (let x = firstX; x <= lastX; x++) {
      for (let y = firstY; y <= lastY; y++) {
        const geography = tileGeography(x, y, zoom);
        tiles.push({ x, y, zoom, time, geography, key: name + ':' + time + ':' + zoom + ':' + x + ':' + y });
      }
    }
    return tiles;
  }

  function observationTileUrl(name, time, host, tile) {
    const path = name === 'radar'
      ? '/api/v2/tiles/radar/' + time + '/' + tile.zoom + '/' + tile.x + '/' + tile.y + '.webp'
      : '/api/v2/tiles/satellite/truecolor/normal/' + time + '/' + tile.zoom + '/' + tile.x + '/' + tile.y + '.webp';
    return host + path;
  }

  function decodeObservationTimes(encoded) {
    if (!Array.isArray(encoded) || !encoded.length || !Number.isFinite(encoded[0])) return [];
    const times = [encoded[0]];
    for (const delta of encoded.slice(1)) {
      if (!Number.isFinite(delta) || delta <= 0) return [];
      times.push(times.at(-1) + delta);
    }
    return times;
  }

  function updateObservationStatus(name) {
    const observation = state.observations[name];
    const status = byId(name + '-status');
    const timeline = byId(name + '-timeline');
    const play = byId(name + '-play');
    const time = byId(name + '-time');
    timeline.disabled = !observation.enabled || !observation.times.length;
    timeline.max = Math.max(0, observation.times.length - 1);
    timeline.value = observation.timeIndex;
    play.disabled = !observation.enabled || observation.times.length < 2;
    byId(name + '-legend').hidden = !observation.enabled;
    byId(name + '-credit').hidden = !observation.enabled;
    if (!observation.enabled) {
      status.textContent = '未启用 · ' + observationConfig[name].coverage;
      time.removeAttribute('datetime');
      time.textContent = '未选时次';
      return;
    }
    if (observation.loading && !observation.times.length) {
      status.textContent = '正在读取公开观测时次清单…';
      return;
    }
    if (!observation.times.length) {
      status.textContent = observation.error || '当前没有可用观测帧，地图保持透明。';
      time.removeAttribute('datetime');
      time.textContent = '无可用帧';
      return;
    }
    const validAt = observation.times[observation.timeIndex] * 1000;
    const isoTime = new Date(validAt).toISOString();
    if (time.dateTime !== isoTime) {
      time.dateTime = isoTime;
      time.textContent = chinaTime.format(validAt) + ' 北京时间';
      timeline.setAttribute('aria-valuetext', time.textContent);
    }
    const tiles = observation.visibleTiles;
    let loaded = 0;
    let failed = 0;
    let lastFailure;
    let lastRequest;
    for (const tile of tiles) {
      const entry = observationTileCache.get(tile.key);
      if (!entry || observation.tileLoads.has(tile.key)) continue;
      if (entry.status === 'loaded') loaded++;
      else {
        failed++;
        lastFailure = entry.error;
      }
      if (!lastRequest || entry.finishedAt > lastRequest.finishedAt) lastRequest = entry;
    }
    const coverage = name === 'radar' && !tiles.length
      ? '当前视窗在雷达覆盖区外，保持透明。'
      : observationConfig[name].coverage;
    const message = [coverage, '观测 ' + time.textContent, observation.listError,
      loaded + '/' + tiles.length + ' 个可见瓦片已载入',
      loaded + failed < tiles.length ? '正在加载本时次瓦片' : '',
      failed ? failed + ' 个瓦片缺帧或暂不可用（该区域透明）' : '', lastFailure,
      observation.nextFrame ? '正在准备下一帧' : '',
      '本页 ' + observation.requestCount + ' 次请求',
      lastRequest ? '最近瓦片 HTTP ' + lastRequest.statusCode + ' / ' + Math.round(lastRequest.durationMs) + ' ms' : '']
      .filter(Boolean).join(' · ');
    if (status.textContent !== message) status.textContent = message;
  }

  async function loadObservationTimes(name, force = false) {
    const observation = state.observations[name];
    const config = observationConfig[name];
    if (observation.loading || (!force && observation.listCheckedAt && Date.now() - observation.listCheckedAt < 5 * 60 * 1000)) return;
    observation.loading = true;
    observation.error = '';
    observation.listError = '';
    updateObservationStatus(name);
    let error;
    for (const host of config.listHosts) {
      try {
        observation.requestCount++;
        const response = await fetch(host + config.listPath, { mode: 'cors', signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const times = decodeObservationTimes(await response.json());
        const selectedTime = observation.times[observation.timeIndex];
        const wasLatest = observation.timeIndex === observation.times.length - 1;
        const matchingTime = times.indexOf(selectedTime);
        observation.timeIndex = (wasLatest && !observation.playing) || matchingTime < 0
          ? Math.max(0, times.length - 1) : matchingTime;
        observation.times = times;
        if (times.length < 2) setObservationPlaying(name, false);
        if (observation.nextFrame && !times.includes(observation.nextFrame.time)) observation.nextFrame = null;
        observation.tileHosts = host.includes('tnn1')
          ? ['https://static.core-tnn1.exptech.dev', 'https://static.core-tyo1.exptech.dev']
          : host.includes('tyo1')
            ? ['https://static.core-tyo1.exptech.dev', 'https://static.core-tnn1.exptech.dev']
            : config.tileHosts;
        observation.listCheckedAt = Date.now();
        observation.error = times.length ? '' : '来源已响应，但目前没有可用观测帧；地图保持透明。';
        observation.loading = false;
        refreshObservationTiles(name);
        scheduleObservationListRefresh(name);
        return;
      } catch (caught) {
        error = caught;
      }
    }
    observation.loading = false;
    observation.listCheckedAt = Date.now();
    observation.listError = '清单更新失败（' + (error?.message || '网络或 CORS') + '）';
    observation.error = observation.listError + (observation.times.length ? '，仍显示上次可用时次。' : '，图层保持透明。');
    refreshObservationTiles(name);
    scheduleObservationListRefresh(name);
  }

  function scheduleObservationListRefresh(name) {
    const observation = state.observations[name];
    const age = Date.now() - observation.listCheckedAt;
    clearTimeout(observation.refreshTimer);
    if (!observation.enabled) return;
    observation.refreshTimer = setTimeout(() => loadObservationTimes(name), Math.max(0, 5 * 60 * 1000 - age));
  }

  function wantedObservationTiles(observation) {
    return [...observation.visibleTiles, ...(observation.nextFrame?.tiles ?? [])];
  }

  function retainObservationTile(key, entry) {
    observationTileCache.delete(key);
    observationTileCache.set(key, entry);
    if (observationTileCache.size <= observationTileLimit) return;
    const wanted = new Set(Object.values(state.observations)
      .flatMap(wantedObservationTiles).map(tile => tile.key));
    for (const [oldKey, oldEntry] of observationTileCache) {
      if (wanted.has(oldKey)) continue;
      oldEntry.bitmap?.close();
      observationTileCache.delete(oldKey);
      if (observationTileCache.size <= observationTileLimit) break;
    }
  }

  function needsObservationTile(tile) {
    const cached = observationTileCache.get(tile.key);
    return !cached || (cached.status === 'failed' && Date.now() - cached.failedAt >= observationFailureAge);
  }

  async function requestObservationTile(name, tile, controller) {
    const observation = state.observations[name];
    const hosts = observation.tileHosts.length ? observation.tileHosts : observationConfig[name].tileHosts;
    const startedAt = performance.now();
    let error;
    let statusCode = 0;
    for (const host of hosts) {
      if (controller.signal.aborted) return;
      try {
        observation.requestCount++;
        const response = await fetch(observationTileUrl(name, tile.time, host, tile), {
          mode: 'cors', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        statusCode = response.status;
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const blob = await response.blob();
        const isEmptyRadarTile = name === 'radar' && blob.size === 35 && await blob.slice(0, 6).text() === 'GIF89a';
        const bitmap = isEmptyRadarTile ? emptyRadarTile : await createImageBitmap(blob);
        if (controller.signal.aborted) {
          bitmap.close();
          return;
        }
        const finishedAt = performance.now();
        retainObservationTile(tile.key, { status: 'loaded', bitmap, statusCode, finishedAt, durationMs: finishedAt - startedAt });
        return;
      } catch (caught) {
        error = caught;
      }
    }
    if (controller.signal.aborted) return;
    const finishedAt = performance.now();
    retainObservationTile(tile.key, { status: 'failed', error: error?.message ?? '网络请求失败',
      statusCode, finishedAt, durationMs: finishedAt - startedAt, failedAt: Date.now() });
  }

  function refreshObservationTiles(name, delay = 0) {
    const observation = state.observations[name];
    const selectedTime = observation.enabled ? observation.times[observation.timeIndex] : undefined;
    observation.visibleTiles = visibleObservationTiles(name, selectedTime);
    if (observation.nextFrame) {
      observation.nextFrame.tiles = visibleObservationTiles(name, observation.nextFrame.time);
    }
    const wanted = new Set(wantedObservationTiles(observation).map(tile => tile.key));
    for (const [key, controller] of observation.tileLoads) {
      if (!wanted.has(key)) controller.abort();
    }
    for (const key of wanted) {
      const entry = observationTileCache.get(key);
      if (entry) retainObservationTile(key, entry);
    }
    clearTimeout(observation.tileTimer);
    observation.tileTimer = 0;
    if (delay) {
      observation.tileTimer = setTimeout(() => {
        observation.tileTimer = 0;
        pumpObservationTiles(name);
        updateObservationStatus(name);
      }, delay);
    } else pumpObservationTiles(name);
    updateObservationFrame(name);
  }

  function pumpObservationTiles(name) {
    const observation = state.observations[name];
    if (!observation.enabled || observation.tileTimer || state.observationTilesTimer) return;
    for (const tile of wantedObservationTiles(observation)) {
      if (observation.tileLoads.size >= observationLoadLimit) break;
      if (observation.tileLoads.has(tile.key) || !needsObservationTile(tile)) continue;
      const controller = new AbortController();
      observation.tileLoads.set(tile.key, controller);
      void requestObservationTile(name, tile, controller).finally(() => {
        observation.tileLoads.delete(tile.key);
        pumpObservationTiles(name);
        updateObservationFrame(name);
      });
    }
  }

  function updateObservationFrame(name) {
    const observation = state.observations[name];
    const frameSettled = tiles => tiles.every(tile => observationTileCache.has(tile.key) && !observation.tileLoads.has(tile.key));
    if (observation.playing && !state.observationTilesTimer) {
      const next = observation.nextFrame;
      // Keep the displayed frame until every tile in the next frame has settled.
      if (next && frameSettled(next.tiles)) {
        observation.timeIndex = observation.times.indexOf(next.time);
        observation.visibleTiles = next.tiles;
        observation.nextFrame = null;
      }
      if (!observation.nextFrame && !observation.playTimer && frameSettled(observation.visibleTiles)) {
        observation.playTimer = setTimeout(() => {
          observation.playTimer = 0;
          if (state.observationTilesTimer || !frameSettled(observation.visibleTiles)) return;
          const last = observation.times.length - 1;
          const index = observation.timeIndex === last
            ? Math.max(0, last + 1 - observationReplayFrames) : observation.timeIndex + 1;
          observation.nextFrame = { time: observation.times[index], tiles: [] };
          refreshObservationTiles(name);
        }, observationConfig[name].interval);
      }
    }
    updateObservationStatus(name);
    scheduleDraw();
  }

  function drawObservationTiles() {
    for (const name of ['satellite', 'radar']) {
      const observation = state.observations[name];
      if (!observation.enabled || !observation.times.length || observation.opacity <= 0) continue;
      const tiles = visibleObservationTiles(name, observation.times[observation.timeIndex]);
      const coverage = name === 'radar' ? radarBounds : bounds;
      const topLeft = project(coverage.west, coverage.north);
      const bottomRight = project(coverage.east, coverage.south);
      ctx.save();
      ctx.beginPath();
      ctx.rect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
      ctx.clip();
      ctx.globalAlpha = observation.opacity;
      for (const tile of tiles) {
        const cached = observationTileCache.get(tile.key);
        if (cached?.status !== 'loaded') continue;
        const upperLeft = project(tile.geography.west, tile.geography.north);
        const lowerRight = project(tile.geography.east, tile.geography.south);
        ctx.drawImage(cached.bitmap, upperLeft.x, upperLeft.y,
          lowerRight.x - upperLeft.x, lowerRight.y - upperLeft.y);
      }
      ctx.restore();
    }
  }

  function drawArrow(x, y, direction, speed, spacing) {
    const length = Math.min(spacing * .7, 18, 7 + speed / 3);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((direction + 180) * Math.PI / 180);
    ctx.beginPath();
    ctx.moveTo(0, length / 2);
    ctx.lineTo(0, -length / 2);
    ctx.moveTo(-length / 4, -length / 5);
    ctx.lineTo(0, -length / 2);
    ctx.lineTo(length / 4, -length / 5);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#f4fbffba';
    ctx.stroke();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = '#123747';
    ctx.stroke();
    ctx.restore();
  }

  function updateForecastTexture(activeLayers, columns, rows) {
    const key = activeLayers.map(([key]) => key).join(',');
    const time = state.times[state.timeIndex];
    const vector = map.dataset.basemap === 'vector';
    if (textureSignature?.samples === state.visibleSamples && textureSignature.time === time
        && textureSignature.key === key && textureSignature.vector === vector) return;
    textureSignature = { samples: state.visibleSamples, time, key, vector };
    forecastTexture.width = columns;
    forecastTexture.height = rows;
    const pixels = textureContext.createImageData(columns, rows);
    const opacity = activeLayers.length === 1 ? .78 : .36;
    state.visibleSamples.forEach((sample, index) => {
      const pixel = ((rows - 1 - Math.floor(index / columns)) * columns + index % columns) * 4;
      const output = [0, 0, 0];
      let alpha = 0;
      for (const [, layer] of activeLayers) {
        const value = valueAt(sample, layer.key);
        if (!Number.isFinite(value)) continue;
        const color = colorAt(value, layer);
        for (let channel = 0; channel < 3; channel++) {
          output[channel] = output[channel] * (1 - opacity) + color[channel] * opacity;
        }
        alpha = alpha * (1 - opacity) + opacity;
      }
      if (!alpha) return;
      for (let channel = 0; channel < 3; channel++) pixels.data[pixel + channel] = output[channel] / alpha;
      pixels.data[pixel + 3] = alpha * (sample.fresh ? 255 : 105) * (vector ? .68 : 1);
    });
    textureContext.putImageData(pixels, 0, 0);
  }

  function drawGrid() {
    if (!state.times.length || !state.activeLayers.size || !state.visibleSamples.length) return;
    const activeLayers = Object.entries(layers).filter(([key]) => state.activeLayers.has(key));
    const lighterHatch = map.dataset.basemap === 'vector';
    const staleColor = lighterHatch ? '#425d6d38' : '#425d6d88';
    const missingColor = lighterHatch ? '#657b8845' : '#657b887a';
    const topLeft = project(bounds.west, bounds.north);
    const bottomRight = project(bounds.east, bounds.south);
    const firstSample = state.visibleSamples[0];
    const lastSample = state.visibleSamples.at(-1);
    const step = state.sampleStep;
    const columns = Math.round((lastSample.longitude - firstSample.longitude) / step) + 1;
    const rows = Math.round((lastSample.latitude - firstSample.latitude) / step) + 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
    ctx.clip();
    updateForecastTexture(activeLayers, columns, rows);
    const left = project(firstSample.longitude - step / 2, lastSample.latitude).x;
    const width = step * columns * scale();
    const north = lastSample.latitude;
    const drawBand = (sourceY, sourceHeight, latitude, latitudeHeight) => {
      const top = project(center.lon, latitude).y;
      const bottom = project(center.lon, latitude - latitudeHeight).y;
      ctx.drawImage(forecastTexture, 0, sourceY, columns, sourceHeight, left, top, width, bottom - top + .1);
    };
    // Draw between the centers of successive rows so the browser interpolates in both directions.
    drawBand(0, .5, north + step / 2, step / 2);
    for (let row = 0; row < rows - 1; row++) {
      drawBand(row + .5, 1, north - row * step, step);
    }
    drawBand(rows - .5, .5, firstSample.latitude, step / 2);
    for (const sample of state.visibleSamples) {
      const { x, y } = project(sample.longitude, sample.latitude);
      const spacing = scale() * sample.step;
      if (!sample.fresh) {
        drawHatch(x - spacing / 2, y - spacing / 2, spacing, sample.record ? staleColor : missingColor);
      }
      if (state.activeLayers.has('wind')) {
        const speed = valueAt(sample, 'wind_speed_10m');
        const direction = valueAt(sample, 'wind_direction_10m');
        if (Number.isFinite(speed) && Number.isFinite(direction) && speed >= .6 && spacing >= 11) {
          drawArrow(x, y, direction, speed, spacing);
        }
      }
    }
    ctx.restore();
  }

  function drawHatch(left, top, spacing, color) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, spacing, spacing);
    ctx.clip();
    ctx.beginPath();
    for (let offset = -spacing; offset < spacing; offset += 7) {
      ctx.moveTo(left + offset, top + spacing);
      ctx.lineTo(left + offset + spacing, top);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function drawPlaces() {
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    const selected = { lon: state.place.longitude, lat: state.place.latitude };
    const markers = [state.place];
    if (map.dataset.basemap !== 'vector' || scale() < weatherBasemap.scaleForZoom(3)) {
      markers.unshift(...popularCities.filter(city => city.name !== state.place.name
        && (state.view.zoom > 1.7 || !['深圳', '杭州'].includes(city.name))));
    }
    for (const city of markers) {
      const lon = city.longitude, lat = city.latitude;
      if (!inBounds({ lon, lat })) continue;
      const { x, y } = project(lon, lat);
      const active = lon === selected.lon && lat === selected.lat;
      ctx.beginPath();
      ctx.arc(x, y, active ? 6 : 3, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#cf5140' : '#284a5c';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = active ? 2 : 1;
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fffffff0';
      ctx.fillStyle = '#173746';
      ctx.lineWidth = 3;
      ctx.strokeText(city.name, x + 8, y + 4);
      ctx.fillText(city.name, x + 8, y + 4);
    }
  }

  function draw() {
    const vector = map.dataset.basemap === 'vector';
    const land = vector ? null : landPath();
    ctx.lineWidth = 1;
    ctx.clearRect(0, 0, state.width, state.height);
    if (land) {
      ctx.fillStyle = '#c2dce8';
      ctx.fillRect(0, 0, state.width, state.height);
      ctx.fillStyle = '#edf1e8';
      ctx.fill(land, 'evenodd');
    }
    drawGrid();
    drawObservationTiles();
    if (land) {
      drawGraticule();
      ctx.strokeStyle = '#294d5cbb';
      ctx.stroke(land);
    }
    drawPlaces();
    updateObservationStatus('satellite');
    updateObservationStatus('radar');
  }

  function windVectorAt(lon, lat) {
    const nearest = [];
    const longitudeScale = Math.cos(lat * Math.PI / 180);
    for (const sample of state.visibleSamples) {
      if (!sample.record || !sample.fresh) continue;
      const speed = valueAt(sample, 'wind_speed_10m');
      const direction = valueAt(sample, 'wind_direction_10m');
      if (!Number.isFinite(speed) || !Number.isFinite(direction) || speed < .5) continue;
      const dx = (sample.record.longitude - lon) * longitudeScale;
      const dy = sample.record.latitude - lat;
      const distance = dx * dx + dy * dy;
      let insertAt = nearest.findIndex(candidate => candidate.distance > distance);
      if (insertAt < 0) insertAt = nearest.length;
      nearest.splice(insertAt, 0, { distance, speed, direction });
      if (nearest.length > 4) nearest.pop();
    }
    if (!nearest.length || nearest[0].distance > state.sampleStep * state.sampleStep * 3) return null;

    let east = 0;
    let north = 0;
    let totalWeight = 0;
    for (const sample of nearest) {
      const radians = sample.direction * Math.PI / 180;
      const weight = 1 / Math.max(sample.distance, .000001);
      east += -sample.speed * Math.sin(radians) * weight;
      north += -sample.speed * Math.cos(radians) * weight;
      totalWeight += weight;
    }
    return { east: east / totalWeight, north: north / totalWeight };
  }

  function respawnParticle(particle) {
    particle.x = Math.random() * state.width;
    particle.y = Math.random() * state.height;
    particle.age = 3 + Math.random() * 5;
  }

  function resetParticles() {
    const count = clamp(Math.round(state.width * state.height / 8000), 36, 108);
    state.particles = Array.from({ length: count }, () => {
      const particle = {};
      respawnParticle(particle);
      return particle;
    });
    state.particleLastFrame = 0;
  }

  function stopParticleAnimation() {
    if (state.particleAnimation) cancelAnimationFrame(state.particleAnimation);
    state.particleAnimation = 0;
    particleCtx.clearRect(0, 0, state.width, state.height);
  }

  function animateParticles(now) {
    state.particleAnimation = 0;
    if (!state.particleEnabled || reducedMotion.matches || document.hidden) return;
    if (now - state.particleLastFrame < 40) {
      state.particleAnimation = requestAnimationFrame(animateParticles);
      return;
    }
    const delta = state.particleLastFrame ? Math.min(.06, (now - state.particleLastFrame) / 1000) : .04;
    state.particleLastFrame = now;
    particleCtx.clearRect(0, 0, state.width, state.height);
    particleCtx.lineWidth = 1.5;
    for (const particle of state.particles) {
      const position = unproject(particle.x, particle.y);
      const vector = windVectorAt(position.lon, position.lat);
      if (!inBounds(position) || !vector || particle.age <= 0) {
        respawnParticle(particle);
        continue;
      }
      const speed = Math.hypot(vector.east, vector.north);
      const pixelsPerSecond = clamp(speed * scale() * 5000 / 111000, 2, 34);
      const directionScale = speed ? pixelsPerSecond / speed : 0;
      const dx = vector.east * directionScale;
      const dy = -vector.north * directionScale;
      const tail = Math.min(7, 2 + pixelsPerSecond * .12);
      particle.x += dx * delta;
      particle.y += dy * delta;
      particle.age -= delta;
      particleCtx.beginPath();
      particleCtx.moveTo(particle.x - dx * tail / Math.max(pixelsPerSecond, 1), particle.y - dy * tail / Math.max(pixelsPerSecond, 1));
      particleCtx.lineTo(particle.x, particle.y);
      particleCtx.strokeStyle = '#0d344c99';
      particleCtx.stroke();
      particleCtx.strokeStyle = '#f7fcffcc';
      particleCtx.lineWidth = .8;
      particleCtx.stroke();
      particleCtx.lineWidth = 1.5;
    }
    state.particleAnimation = requestAnimationFrame(animateParticles);
  }

  function updateParticleControl() {
    const button = byId('wind-toggle');
    button.disabled = reducedMotion.matches;
    button.setAttribute('aria-pressed', String(state.particleEnabled && !reducedMotion.matches));
    button.setAttribute('aria-label', reducedMotion.matches
      ? '已按系统设置减少动态效果'
      : state.particleEnabled ? '暂停风场粒子' : '播放风场粒子');
    button.textContent = reducedMotion.matches ? '减少动态效果' : state.particleEnabled ? '粒子暂停' : '粒子播放';
    if (button.disabled || !state.particleEnabled) {
      stopParticleAnimation();
      return;
    }
    if (!state.particles.length) resetParticles();
    if (!state.particleAnimation) state.particleAnimation = requestAnimationFrame(animateParticles);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || 1;
    const height = rect.height || 1;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.ceil(width * ratio);
    const pixelHeight = Math.ceil(height * ratio);
    if (width === state.width && height === state.height && canvas.width === pixelWidth && canvas.height === pixelHeight) return;
    state.width = width;
    state.height = height;
    state.view.zoom = Math.min(state.view.zoom, zoomLimit());
    basemap.setView(state.view.lon, state.view.lat, scale(), true);
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    particleCanvas.width = canvas.width;
    particleCanvas.height = canvas.height;
    particleCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    resetParticles();
    scheduleDraw();
    scheduleGridRefresh(0);
    scheduleObservationTileRefresh();
    updateParticleControl();
  }

  function updateLegend() {
    const container = byId('forecast-legends');
    const rows = Object.entries(layers).filter(([key]) => state.activeLayers.has(key)).map(([key, layer]) => {
      const row = document.createElement('div');
      const title = document.createElement('strong');
      const unit = document.createElement('span');
      const bar = document.createElement('div');
      const values = document.createElement('div');
      row.className = 'forecast-legend-row';
      title.textContent = layer.label;
      unit.textContent = layer.unit;
      bar.className = 'forecast-legend-bar';
      bar.style.background = 'linear-gradient(to right,' + layer.colors.join(',') + ')';
      values.className = 'forecast-legend-values';
      values.replaceChildren(...layer.stops.map(stop => {
        const label = document.createElement('span');
        label.textContent = String(stop);
        return label;
      }));
      row.append(title, unit, bar, values);
      return row;
    });
    container.replaceChildren(...rows);
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.textContent = '所有预报色层已关闭。';
      container.replaceChildren(empty);
    }
  }

  function updateReadout() {
    const position = { lon: state.place.longitude, lat: state.place.latitude };
    const readout = byId('map-value');
    const values = byId('map-values');
    const coords = byId('grid-coordinate');
    coords.textContent = '';
    values.replaceChildren();
    readout.removeAttribute('data-grid-latitude');
    readout.removeAttribute('data-grid-longitude');
    readout.removeAttribute('data-valid-time');
    readout.removeAttribute('data-wind-direction');
    if (!inBounds(position)) {
      readout.textContent = '所选地点在地图覆盖区外';
      return;
    }
    if (!state.times.length) {
      readout.textContent = '暂无网格预报';
      return;
    }
    const longitudeScale = Math.cos(position.lat * Math.PI / 180);
    const nearest = state.visibleSamples
      .filter(sample => sample.record)
      .map(sample => {
        const dx = (sample.record.longitude - position.lon) * longitudeScale;
        const dy = sample.record.latitude - position.lat;
        return { sample, distance: dx * dx + dy * dy };
      })
      .sort((a, b) => a.distance - b.distance)[0];
    if (!nearest || nearest.distance > state.sampleStep * state.sampleStep * 3) {
      readout.textContent = state.gridLoading ? '正在获取所选地点的可见网格…' : '所选地点未覆盖在当前视窗网格内';
      return;
    }
    readout.textContent = nearest.sample.fresh ? 'DWD ICON Global · ' + chinaTime.format(state.times[state.timeIndex]) + ' 北京时间'
      : '缓存已过期 · 最近获取 ' + chinaTime.format(nearest.sample.savedAt) + ' 北京时间';
    readout.dataset.gridLatitude = nearest.sample.record.latitude.toFixed(6);
    readout.dataset.gridLongitude = nearest.sample.record.longitude.toFixed(6);
    readout.dataset.validTime = new Date(state.times[state.timeIndex]).toISOString();
    for (const [key, layer] of Object.entries(layers)) {
      const value = valueAt(nearest.sample, layer.key);
      const row = document.createElement('span');
      const label = document.createElement('span');
      const amount = document.createElement('b');
      row.dataset.layer = key;
      row.dataset.value = Number.isFinite(value) ? String(value) : '';
      label.textContent = layer.label;
      amount.textContent = format(value, ' ' + layer.unit);
      row.append(label, amount);
      values.append(row);
    }
    const direction = valueAt(nearest.sample, 'wind_direction_10m');
    const wind = values.querySelector('[data-layer="wind"] b');
    if (Number.isFinite(direction) && wind) {
      readout.dataset.windDirection = String(direction);
      wind.textContent += ' · 来向 ' + format(direction, '°');
    }
    coords.textContent = 'DWD 原生格点中心 ' + coordsLabel({
      lon: nearest.sample.record.longitude, lat: nearest.sample.record.latitude,
    })
      + ' · ' + nearest.sample.record.latitude.toFixed(5) + ', ' + nearest.sample.record.longitude.toFixed(5);
  }

  let playTimer;
  function setPlaying(playing) {
    clearInterval(playTimer);
    byId('play').textContent = playing ? '暂停' : '播放';
    if (playing) playTimer = setInterval(() => setTimeIndex((state.timeIndex + 1) % state.times.length), 650);
    else playTimer = undefined;
  }

  function setTimeIndex(index) {
    const last = state.times.length - 1;
    const ready = last >= 0;
    state.timeIndex = ready ? clamp(index, 0, last) : 0;
    timeline.disabled = !ready;
    timeline.max = Math.max(0, last);
    timeline.value = state.timeIndex;
    byId('play').disabled = !ready;
    byId('previous-hour').disabled = !ready || state.timeIndex === 0;
    byId('next-hour').disabled = !ready || state.timeIndex === last;
    const time = byId('frame-time');
    if (ready) {
      const validAt = state.times[state.timeIndex];
      time.dateTime = new Date(validAt).toISOString();
      time.textContent = chinaTime.format(validAt) + ' 北京时间';
      timeline.setAttribute('aria-valuetext', time.textContent);
    } else {
      time.removeAttribute('datetime');
      time.textContent = '暂无预报时次';
      timeline.removeAttribute('aria-valuetext');
    }
    resetParticles();
    updateReadout();
    scheduleDraw();
  }

  let landFailed = false;
  let gridError = '';
  function updateBasemapStatus(status) {
    map.dataset.basemap = status;
    byId('vector-credit').hidden = status !== 'vector';
    byId('land-credit').hidden = status === 'vector' || landFailed;
    byId('retry-basemap').hidden = status !== 'fallback';
    mapStatus();
    scheduleDraw();
  }

  function mapStatus() {
    let baseMessage = '';
    if (map.dataset.basemap === 'fallback') {
      baseMessage = landFailed ? '底图不可用，保留经纬网。' : '矢量底图不可用，已切换至简版海岸线。';
    }
    byId('map-status').textContent = [baseMessage, state.gridMessage].filter(Boolean).join(' ');
    byId('retry-map').hidden = !gridError;
  }

  async function loadLand() {
    try {
      const response = await fetch('./land.json', { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const land = await response.json();
      if (!Array.isArray(land.rings) || !land.rings.length) throw Error('海岸线缺失');
      state.rings = land.rings;
      landFailed = false;
    } catch {
      landFailed = true;
    }
    updateBasemapStatus(map.dataset.basemap);
  }

  function visibleBounds() {
    const upperLeft = unproject(0, 0);
    const lowerRight = unproject(state.width, state.height);
    return {
      west: Math.max(bounds.west, upperLeft.lon), east: Math.min(bounds.east, lowerRight.lon),
      south: Math.max(bounds.south, lowerRight.lat), north: Math.min(bounds.north, upperLeft.lat),
    };
  }

  function latticeCount(range, step) {
    const first = Math.ceil(range.min / step - 1e-8);
    const last = Math.floor(range.max / step + 1e-8);
    return Math.max(0, last - first + 1);
  }

  function buildVisibleSamples() {
    const area = visibleBounds();
    if (area.east <= area.west || area.north <= area.south) return { step: sampleSteps.at(-1), samples: [] };
    const longitudeRange = { min: area.west, max: area.east };
    const latitudeRange = { min: area.south, max: area.north };
    const step = sampleSteps.find(candidate =>
      latticeCount(longitudeRange, candidate) * latticeCount(latitudeRange, candidate) <= maxVisiblePoints
    ) ?? sampleSteps.at(-1);
    // At street zooms the viewport can fit between weather grid points.
    const streetView = step === sampleSteps[0] && (area.east - area.west < 2 * step || area.north - area.south < 2 * step);
    const padding = streetView ? step : 0;
    const firstLongitude = Math.ceil(Math.max(bounds.west, area.west - padding) / step - 1e-8);
    const lastLongitude = Math.floor(Math.min(bounds.east, area.east + padding) / step + 1e-8);
    const firstLatitude = Math.ceil(Math.max(bounds.south, area.south - padding) / step - 1e-8);
    const lastLatitude = Math.floor(Math.min(bounds.north, area.north + padding) / step + 1e-8);
    const samples = [];
    for (let latitudeIndex = firstLatitude; latitudeIndex <= lastLatitude; latitudeIndex++) {
      for (let longitudeIndex = firstLongitude; longitudeIndex <= lastLongitude; longitudeIndex++) {
        const latitude = Number((latitudeIndex * step).toFixed(6));
        const longitude = Number((longitudeIndex * step).toFixed(6));
        samples.push({
          key: step.toFixed(3) + ':' + latitudeIndex + ':' + longitudeIndex,
          latitude, longitude, step,
        });
      }
    }
    return { step, samples };
  }

  function cacheEntry(key) {
    const entry = gridCache.get(key);
    if (!entry) return null;
    gridCache.delete(key);
    gridCache.set(key, entry);
    return entry;
  }

  function syncVisibleSamples() {
    const now = Date.now();
    state.visibleSamples = state.desiredSamples.map(sample => {
      const cached = cacheEntry(sample.key);
      return {
        ...sample,
        record: cached?.record ?? null,
        savedAt: cached?.savedAt ?? 0,
        fresh: Boolean(cached && now - cached.savedAt < cacheMaxAge),
      };
    });
    updateReadout();
    updateGridMetadata();
    scheduleDraw();
  }

  function retainCache(key, entry) {
    gridCache.delete(key);
    gridCache.set(key, entry);
    while (gridCache.size > maxCachedPoints) gridCache.delete(gridCache.keys().next().value);
  }

  function timeToUtc(time) {
    return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(time) ? time : time + 'Z');
  }

  function parseGrid(response, samples, receivedAt) {
    const entries = Array.isArray(response) ? response : [response];
    if (entries.length !== samples.length) throw Error('网格点数量与响应不匹配');
    const validTimes = entries.map(point => point?.hourly?.time).find(times =>
      Array.isArray(times) && times.length === 49 && times.every((time, index) =>
        Number.isFinite(timeToUtc(time)) && (!index || timeToUtc(time) - timeToUtc(times[index - 1]) === hour)));
    if (!validTimes) throw Error('预报时次缺失');
    const startMs = timeToUtc(validTimes[0]);
    const records = entries.map(entry => {
      const hourly = entry?.hourly;
      if (!Number.isFinite(entry?.longitude) || !Number.isFinite(entry?.latitude)
          || !hourly || !fields.every(key => Array.isArray(hourly[key]) && hourly[key].length === validTimes.length)
          || !hourly.time.every((time, index) => time === validTimes[index])) return null;
      return {
        latitude: entry.latitude,
        longitude: entry.longitude,
        hourly,
        startMs,
        savedAt: receivedAt,
      };
    });
    if (!records.some(Boolean)) throw Error('未收到完整的 ICON 格点变量');
    return { times: validTimes.map(timeToUtc), records };
  }

  function updateTimelineLabels() {
    byId('timeline-labels').replaceChildren(...[0, 24, 48].map(index => {
      const label = document.createElement('span');
      label.textContent = state.times[index] ? chinaTime.format(state.times[index]) : '—';
      return label;
    }));
  }

  function updateGridMetadata() {
    const records = state.visibleSamples.filter(sample => sample.record);
    const freshCount = state.visibleSamples.filter(sample => sample.record && sample.fresh).length;
    const latitude = state.view.lat;
    const northSouthKm = state.sampleStep * 111.2;
    const eastWestKm = northSouthKm * Math.cos(latitude * Math.PI / 180);
    const decimation = Math.max(1, Math.round(state.sampleStep / sampleSteps[0]));
    const sampling = state.sampleStep <= .15
      ? '显示采样约 ' + Math.round(northSouthKm) + ' × ' + Math.round(eastWestKm) + ' km，接近原生格点'
      : '显示采样约 ' + Math.round(northSouthKm) + ' × ' + Math.round(eastWestKm) + ' km，约 ' + decimation + ' 倍降采样';
    const requestInfo = state.gridRequestInfo;
    byId('grid-meta').textContent = 'DWD ICON Global 原生格点约 13 km · ' + sampling
      + ' · 可见采样 ' + freshCount + '/' + state.visibleSamples.length + ' 点'
      + (requestInfo ? ' · 最近请求 ' + requestInfo.points + ' 点 / HTTP ' + requestInfo.status
        + ' / ' + Math.round(requestInfo.durationMs) + ' ms · 本页 ' + state.gridRequestCount + ' 次' : '')
      + ' · 当前预报有效时次 ' + (state.times[state.timeIndex] ? chinaTime.format(state.times[state.timeIndex]) + ' 北京时间' : '等待数据')
      + ' · 起报时间未由 Forecast API 返回';
    if (!records.length) {
      byId('retrieved-time').textContent = '尚未收到当前区域网格数据。';
      return;
    }
    const oldest = Math.min(...records.map(sample => sample.savedAt));
    byId('retrieved-time').textContent = (freshCount === records.length
      ? '可见区域数据至少于 '
      : '可见区域含过期格点，最早缓存于 ')
      + chinaTime.format(oldest) + '（北京时间）获取。';
  }

  function scheduleFreshnessCheck() {
    clearTimeout(state.gridFreshnessTimer);
    const nextExpiry = state.visibleSamples
      .filter(sample => sample.record && sample.fresh)
      .reduce((earliest, sample) => Math.min(earliest, sample.savedAt + cacheMaxAge), Infinity);
    if (!Number.isFinite(nextExpiry)) return;
    state.gridFreshnessTimer = setTimeout(() => {
      syncVisibleSamples();
      scheduleGridRefresh(0);
      scheduleFreshnessCheck();
    }, Math.max(100, nextExpiry - Date.now() + 25));
  }

  function scheduleGridRefresh(delay = 350) {
    clearTimeout(state.gridRefreshTimer);
    state.gridRefreshTimer = setTimeout(refreshGrid, delay);
  }

  function loadGrid() {
    scheduleGridRefresh(0);
  }

  async function refreshGrid() {
    const next = buildVisibleSamples();
    state.sampleStep = next.step;
    state.desiredSamples = next.samples;
    syncVisibleSamples();
    if (!next.samples.length) {
      state.gridMessage = '当前视窗位于 DWD ICON Global 地图范围外。';
      gridError = '';
      mapStatus();
      return;
    }
    const now = Date.now();
    const missing = next.samples.filter(sample => {
      const cached = gridCache.get(sample.key);
      return !cached || now - cached.savedAt >= cacheMaxAge;
    });
    if (!missing.length) {
      state.gridMessage = '';
      gridError = '';
      mapStatus();
      scheduleFreshnessCheck();
      return;
    }
    if (state.gridRequest) {
      state.gridRefreshQueued = true;
      state.gridMessage = '正在载入新的可见区域，等待当前区域请求完成…';
      mapStatus();
      return;
    }

    const waitUntil = Math.max(state.gridLastBatchAt + gridBatchMinInterval, state.gridBackoffUntil);
    if (waitUntil > now) {
      state.gridMessage = state.gridBackoffUntil > now
        ? '预报服务限流，已退避并合并视窗请求…'
        : '正在合并快速视窗变化，稍后请求最新区域…';
      mapStatus();
      scheduleGridRefresh(waitUntil - now);
      return;
    }

    state.gridRefreshQueued = false;
    state.gridLastBatchAt = now;
    state.gridLoading = true;
    state.gridMessage = '正在获取当前视窗的 ' + missing.length + ' 个 DWD ICON 格点…';
    gridError = '';
    mapStatus();
    const controller = new AbortController();
    state.gridRequest = controller;
    const selectedTime = state.times[state.timeIndex];
    let loadedCount = 0;
    let requestError = null;
    try {
      for (let offset = 0; offset < missing.length; offset += requestChunkSize) {
        if (offset && state.gridRefreshQueued) break;
        if (offset) {
          const requestGap = Math.max(0, state.gridLastBatchAt + gridBatchMinInterval - Date.now());
          if (requestGap) await new Promise(resolve => setTimeout(resolve, requestGap));
          if (state.gridRefreshQueued) break;
          state.gridLastBatchAt = Date.now();
        }
        const chunk = missing.slice(offset, offset + requestChunkSize);
        const startedAt = performance.now();
        const requestUrl = new URL(forecastUrl);
        requestUrl.search = new URLSearchParams({
          latitude: chunk.map(sample => sample.latitude).join(','),
          longitude: chunk.map(sample => sample.longitude).join(','),
          hourly: fields.join(','),
          timezone: 'GMT',
          forecast_hours: '49',
          models: 'dwd_icon_global_native',
          elevation: chunk.map(() => 'nan').join(','),
          cell_selection: 'nearest',
          wind_speed_unit: 'kmh',
        });
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        state.gridRequestCount++;
        const response = await fetch(requestUrl, { signal });
        if (!response.ok) {
          const error = new Error('HTTP ' + response.status);
          error.status = response.status;
          const retryAfterHeader = response.headers.get('Retry-After');
          const retryAfter = Number(retryAfterHeader);
          if (Number.isFinite(retryAfter) && retryAfter > 0) {
            error.retryAfterMs = retryAfter * 1000;
          } else if (retryAfterHeader) {
            const retryAt = Date.parse(retryAfterHeader);
            if (Number.isFinite(retryAt)) error.retryAfterMs = Math.max(0, retryAt - Date.now());
          }
          throw error;
        }
        const receivedAt = Date.now();
        const payload = await response.json();
        const parsed = parseGrid(payload, chunk, receivedAt);
        parsed.records.forEach((record, index) => {
          if (record) {
            retainCache(chunk[index].key, { record, savedAt: receivedAt });
            loadedCount++;
          }
        });
        if (offset === 0 || !state.times.length) {
          state.times = parsed.times;
          const matchingIndex = parsed.times.indexOf(selectedTime);
          setTimeIndex(matchingIndex >= 0 ? matchingIndex : 0);
          updateTimelineLabels();
        }
        state.gridRequestInfo = {
          points: chunk.length,
          status: response.status,
          durationMs: performance.now() - startedAt,
        };
        syncVisibleSamples();
        state.gridMessage = '已获取 ' + loadedCount + '/' + missing.length + ' 个 DWD ICON 格点…';
        mapStatus();
      }
      if (state.gridRefreshQueued) {
        state.gridMessage = '视窗已移动，正在继续获取最新区域…';
      } else {
        state.gridMessage = '';
      }
      gridError = '';
      syncVisibleSamples();
      scheduleFreshnessCheck();
      if (!state.gridRefreshQueued) {
        state.gridBackoffUntil = 0;
        state.gridBackoffCount = 0;
      }
    } catch (error) {
      requestError = error;
      let backoffMs = 0;
      if (error.status === 429) {
        state.gridBackoffCount = Math.min(6, state.gridBackoffCount + 1);
        backoffMs = error.retryAfterMs || Math.min(60000, gridBackoffBase * 2 ** (state.gridBackoffCount - 1));
        state.gridBackoffUntil = Date.now() + backoffMs;
        state.gridMessage = '预报服务限流，已退避 ' + Math.ceil(backoffMs / 1000) + ' 秒后重试；过期缓存已标记。';
      } else {
        state.gridMessage = 'DWD ICON 网格请求失败（' + (error.status ? 'HTTP ' + error.status : '网络或超时') + '），过期缓存已标记。';
      }
      gridError = state.gridMessage;
      mapStatus();
      updateGridMetadata();
      if (backoffMs && state.gridBackoffCount <= 3) scheduleGridRefresh(backoffMs);
    } finally {
      state.gridRequest = null;
      state.gridLoading = false;
      if (state.gridRefreshQueued && !requestError) {
        state.gridRefreshQueued = false;
        const nextBatchAt = Math.max(state.gridLastBatchAt + gridBatchMinInterval, state.gridBackoffUntil);
        scheduleGridRefresh(Math.max(0, nextBatchAt - Date.now()));
      }
      updateReadout();
    }
  }

  function renderPlace({ current, daily, timezone_abbreviation, timezone }) {
    byId('place-temperature').textContent = format(current.temperature_2m, ' °C');
    byId('place-condition').textContent = conditionFor(current.weather_code, current.is_day)[0];
    byId('place-time').textContent = current.time.replace('T', ' ') + ' ' + (timezone_abbreviation ?? timezone ?? '');
    byId('current-metrics').replaceChildren(...[
      ['体感温度', format(current.apparent_temperature, ' °C')],
      ['相对湿度', format(current.relative_humidity_2m, '%')],
      ['风速', format(current.wind_speed_10m, ' km/h')],
      ['近期降水', format(current.precipitation, ' mm')],
    ].map(([label, value]) => {
      const metric = document.createElement('div');
      const term = document.createElement('dt');
      const definition = document.createElement('dd');
      term.textContent = label;
      definition.textContent = value;
      metric.append(term, definition);
      return metric;
    }));
    byId('place-forecast').replaceChildren(...daily.time.slice(1, 8).map((date, offset) => {
      const index = offset + 1;
      const row = document.createElement('li');
      const day = document.createElement('strong');
      const time = document.createElement('time');
      const condition = document.createElement('span');
      const range = document.createElement('b');
      day.textContent = offset ? weekdays.format(new Date(date + 'T12:00:00Z')) : '明天';
      time.dateTime = date;
      time.textContent = date.slice(5).replace('-', '/');
      condition.textContent = conditionFor(daily.weather_code[index])[0];
      range.textContent = format(daily.temperature_2m_max[index], '°', true) + ' / ' + format(daily.temperature_2m_min[index], '°', true);
      row.append(day, time, condition, range);
      return row;
    }));
  }

  let placeRequest;
  async function selectPlace(city) {
    placeRequest?.abort();
    const request = new AbortController();
    placeRequest = request;
    state.place = city;
    byId('place-name').textContent = city.name;
    byId('place-coordinates').textContent = [locationLabel(city),
      coordsLabel({ lon: city.longitude, lat: city.latitude })].filter(Boolean).join(' · ');
    const status = byId('place-status');
    status.textContent = '正在获取地点预报…';
    byId('retry-place').hidden = true;
    byId('place-weather').hidden = true;
    updateReadout();
    scheduleDraw();
    try {
      const weather = await fetchLocationWeather(city, request);
      if (request.signal.aborted) return;
      renderPlace(weather);
      status.textContent = '';
      byId('place-weather').hidden = false;
    } catch {
      if (request.signal.aborted) return;
      status.textContent = '地点预报暂不可用。';
      byId('retry-place').hidden = false;
    }
  }

  function selectPoint(point) {
    const outside = '请选择东经 70–140°、北纬 15–55°范围内的地点。';
    if (!inBounds(point)) {
      state.gridMessage = outside;
      mapStatus();
      return;
    }
    if (state.gridMessage === outside) {
      state.gridMessage = '';
      mapStatus();
    }
    const selected = project(point.lon, point.lat);
    const city = popularCities.find(city => {
      const marker = project(city.longitude, city.latitude);
      return Math.hypot(marker.x - selected.x, marker.y - selected.y) <= 7;
    });
    selectPlace(city ?? { name: '地图选点', longitude: Number(point.lon.toFixed(4)), latitude: Number(point.lat.toFixed(4)) });
  }

  let searchRequest;
  const input = byId('city-query');
  const searchPanel = byId('search-panel');
  const searchButton = byId('search-button');
  function closeSearch() {
    searchRequest?.abort();
    searchPanel.hidden = true;
    searchButton.setAttribute('aria-expanded', 'false');
  }

  function showSearchResults(cities, message) {
    byId('search-status').textContent = message;
    byId('search-results').replaceChildren(...cities.map(city => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      const region = document.createElement('span');
      button.type = 'button';
      button.textContent = city.name;
      region.textContent = locationLabel(city);
      button.append(region);
      button.addEventListener('click', () => {
        input.value = city.name;
        input.focus();
        closeSearch();
        const point = { lon: city.longitude, lat: city.latitude };
        if (inBounds(point)) moveView(point.lon, point.lat);
        selectPlace(city);
      });
      row.append(button);
      return row;
    }));
    searchPanel.hidden = false;
    searchButton.setAttribute('aria-expanded', 'true');
  }

  byId('search-form').addEventListener('submit', async event => {
    event.preventDefault();
    searchRequest?.abort();
    const query = input.value.trim();
    if (!query) {
      showSearchResults([], '请输入城市名称。');
      input.focus();
      return;
    }
    const request = new AbortController();
    searchRequest = request;
    showSearchResults([], '正在搜索…');
    try {
      const cities = await searchCities(query, request);
      if (request.signal.aborted) return;
      showSearchResults(cities, cities.length ? '选择城市查看预报' : '没有找到城市，请尝试全名或拼音。');
    } catch {
      if (request.signal.aborted) return;
      const cities = localCities(query);
      showSearchResults(cities, cities.length ? '在线搜索暂不可用，以下是本地城市。' : '在线搜索暂不可用，可点击地图选点。');
    }
  });
  input.addEventListener('input', closeSearch);
  document.addEventListener('click', event => {
    if (!event.target.closest('.search')) closeSearch();
  });
  document.querySelector('.search').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !searchPanel.hidden) {
      event.preventDefault();
      closeSearch();
      input.focus();
    }
  });

  byId('layer-list').addEventListener('click', event => {
    const button = event.target.closest('[data-layer]');
    if (!button) return;
    const layer = button.dataset.layer;
    const enabled = !state.activeLayers.has(layer);
    if (enabled) state.activeLayers.add(layer);
    else state.activeLayers.delete(layer);
    button.setAttribute('aria-pressed', String(enabled));
    updateLegend();
    updateReadout();
    scheduleDraw();
  });
  timeline.addEventListener('input', () => {
    setPlaying(false);
    setTimeIndex(Number(timeline.value));
  });
  byId('previous-hour').addEventListener('click', () => { setPlaying(false); setTimeIndex(state.timeIndex - 1); });
  byId('next-hour').addEventListener('click', () => { setPlaying(false); setTimeIndex(state.timeIndex + 1); });
  byId('play').addEventListener('click', () => setPlaying(!playTimer));
  byId('zoom-in').addEventListener('click', () => zoomAt(1.4));
  byId('zoom-out').addEventListener('click', () => zoomAt(1 / 1.4));
  byId('reset-view').addEventListener('click', () => { state.view.zoom = 1; moveView(center.lon, center.lat); });
  byId('retry-map').addEventListener('click', loadGrid);
  byId('retry-basemap').addEventListener('click', () => {
    if (landFailed) void loadLand();
    void basemap.load();
  });
  byId('retry-place').addEventListener('click', () => selectPlace(state.place));

  function setObservationPlaying(name, playing) {
    const observation = state.observations[name];
    clearTimeout(observation.playTimer);
    observation.playTimer = 0;
    observation.nextFrame = null;
    observation.playing = playing;
    byId(name + '-play').textContent = playing ? '暂停' : '播放';
  }

  for (const name of ['satellite', 'radar']) {
    const observation = state.observations[name];
    byId(name + '-enabled').addEventListener('change', event => {
      observation.enabled = event.target.checked;
      if (observation.enabled) void loadObservationTimes(name, true);
      else {
        setObservationPlaying(name, false);
        clearTimeout(observation.refreshTimer);
      }
      refreshObservationTiles(name);
    });
    byId(name + '-opacity').addEventListener('input', event => {
      observation.opacity = Number(event.target.value) / 100;
      byId(name + '-opacity-value').textContent = event.target.value + '%';
      scheduleDraw();
    });
    byId(name + '-timeline').addEventListener('input', event => {
      setObservationPlaying(name, false);
      observation.timeIndex = clamp(Number(event.target.value), 0, observation.times.length - 1);
      refreshObservationTiles(name, observationScrubDelay);
    });
    byId(name + '-play').addEventListener('click', () => {
      setObservationPlaying(name, !observation.playing);
      refreshObservationTiles(name);
    });
  }

  function relativePoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  let drag;
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const point = relativePoint(event);
    drag = { ...point, id: event.pointerId, view: { ...state.view }, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const { x, y } = relativePoint(event);
    const dx = x - drag.x, dy = y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    canvas.classList.add('dragging');
    moveView(drag.view.lon - dx / scale(), inverseMercator(mercatorDegrees(drag.view.lat) + dy / scale()));
  });
  canvas.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved) {
      const { x, y } = relativePoint(event);
      selectPoint(unproject(x, y));
    }
    drag = undefined;
    canvas.classList.remove('dragging');
  });
  canvas.addEventListener('lostpointercapture', () => { drag = undefined; canvas.classList.remove('dragging'); });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const { x, y } = relativePoint(event);
    zoomAt(event.deltaY < 0 ? 1.18 : 1 / 1.18, x, y);
  }, { passive: false });
  canvas.addEventListener('keydown', event => {
    const { lon, lat } = state.view;
    const delta = 45 / scale();
    const north = mercatorDegrees(lat);
    switch (event.key) {
      case 'ArrowLeft': moveView(lon - delta, lat); break;
      case 'ArrowRight': moveView(lon + delta, lat); break;
      case 'ArrowUp': moveView(lon, inverseMercator(north + delta)); break;
      case 'ArrowDown': moveView(lon, inverseMercator(north - delta)); break;
      case '+': case '=': zoomAt(1.4); break;
      case '-': zoomAt(1 / 1.4); break;
      case 'Enter': selectPoint({ lon, lat }); break;
      default: return;
    }
    event.preventDefault();
  });
  resize();
  new ResizeObserver(resize).observe(map);
  updateLegend();
  loadLand();
  void basemap.load();
  updateObservationStatus('satellite');
  updateObservationStatus('radar');
  selectPlace(state.place);
})();
