'use strict';

(() => {
  const { forecastUrl, popularCities, format, locationLabel, conditionFor, weekdays,
    fetchJson, fetchLocationWeather, localCities, searchCities } = weatherData;
  const byId = id => document.getElementById(id);
  const canvas = byId('map-canvas');
  const ctx = canvas.getContext('2d');
  const map = canvas.parentElement;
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
  const step = 5;
  const columns = 15;
  const rows = 9;
  const hour = 3600000;
  const points = Array.from({ length: rows * columns }, (_, i) => ({
    lon: bounds.west + i % columns * step,
    lat: bounds.south + Math.floor(i / columns) * step,
  }));
  const fields = [...Object.values(layers).map(layer => layer.key), 'wind_direction_10m'];
  const state = {
    rings: null, grid: [], times: [], timeIndex: 0, layer: 'wind', place: popularCities[0],
    view: { ...center, zoom: 1 }, width: 1, height: 1, animation: 0,
  };
  const chinaTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const inBounds = ({ lon, lat }) => lon >= bounds.west && lon <= bounds.east && lat >= bounds.south && lat <= bounds.north;

  function coordsLabel({ lon, lat }) {
    return Math.abs(lat).toFixed(2) + '°' + (lat < 0 ? 'S' : 'N')
      + ' · ' + Math.abs(lon).toFixed(2) + '°' + (lon < 0 ? 'W' : 'E');
  }

  function scale() {
    return Math.min(state.width / 76, state.height / 48) * state.view.zoom;
  }

  function project(lon, lat) {
    const factor = scale();
    return { x: state.width / 2 + (lon - state.view.lon) * factor,
      y: state.height / 2 - (lat - state.view.lat) * factor };
  }

  function unproject(x, y) {
    const factor = scale();
    return { lon: state.view.lon + (x - state.width / 2) / factor,
      lat: state.view.lat - (y - state.height / 2) / factor };
  }

  function moveView(lon, lat) {
    state.view.lon = clamp(lon, bounds.west, bounds.east);
    state.view.lat = clamp(lat, bounds.south, bounds.north);
    scheduleDraw();
  }

  function zoomAt(multiplier, x = state.width / 2, y = state.height / 2) {
    const anchor = unproject(x, y);
    state.view.zoom = clamp(state.view.zoom * multiplier, .8, 5);
    const after = unproject(x, y);
    moveView(state.view.lon + anchor.lon - after.lon, state.view.lat + anchor.lat - after.lat);
  }

  function pointIndex({ lon, lat }) {
    return Math.round((lat - bounds.south) / step) * columns + Math.round((lon - bounds.west) / step);
  }

  function valueAt(index, key) {
    return state.grid[index]?.[key]?.[state.timeIndex];
  }

  function bandFor(value, layer) {
    return layer.stops.reduce((band, stop, index) => value >= stop ? index : band, 0);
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

  function drawGrid() {
    if (!state.times.length) return;
    const layer = layers[state.layer];
    const topLeft = project(bounds.west, bounds.north);
    const bottomRight = project(bounds.east, bounds.south);
    const spacing = scale() * step;
    ctx.save();
    ctx.beginPath();
    ctx.rect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
    ctx.clip();
    points.forEach(({ lon, lat }, index) => {
      const { x, y } = project(lon, lat);
      if (x + spacing < 0 || x - spacing > state.width || y + spacing < 0 || y - spacing > state.height) return;
      const value = valueAt(index, layer.key);
      const direction = valueAt(index, 'wind_direction_10m');
      const available = Number.isFinite(value) && (state.layer !== 'wind' || Number.isFinite(direction));
      ctx.globalAlpha = .84;
      ctx.fillStyle = available ? layer.colors[bandFor(value, layer)] : '#b2c2ca';
      const left = x - spacing / 2;
      const top = y - spacing / 2;
      ctx.fillRect(left, top, spacing + .15, spacing + .15);
      ctx.globalAlpha = 1;
      if (!available) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, spacing, spacing);
        ctx.clip();
        ctx.beginPath();
        for (let offset = -spacing; offset < spacing; offset += 5) {
          ctx.moveTo(left + offset, top + spacing);
          ctx.lineTo(left + offset + spacing, top);
        }
        ctx.strokeStyle = '#657b887a';
        ctx.stroke();
        ctx.restore();
      } else if (state.layer === 'wind' && value > 0) {
        drawArrow(x, y, direction, value, spacing);
      }
    });
    ctx.restore();
    ctx.strokeStyle = '#315e76a0';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
    ctx.setLineDash([]);
  }

  function drawPlaces() {
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    const selected = { lon: state.place.longitude, lat: state.place.latitude };
    const markers = popularCities.filter(city => city.name !== state.place.name && (state.view.zoom > 1.7 || !['深圳', '杭州'].includes(city.name)));
    markers.push(state.place);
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
    ctx.lineWidth = 1;
    ctx.fillStyle = '#c2dce8';
    ctx.fillRect(0, 0, state.width, state.height);
    const land = landPath();
    ctx.fillStyle = '#edf1e8';
    ctx.fill(land, 'evenodd');
    drawGrid();
    drawGraticule();
    ctx.strokeStyle = '#294d5cbb';
    ctx.stroke(land);
    drawPlaces();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    state.width = rect.width || 1;
    state.height = rect.height || 1;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.ceil(state.width * ratio);
    canvas.height = Math.ceil(state.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    scheduleDraw();
  }

  function updateLegend() {
    const layer = layers[state.layer];
    byId('legend-name').textContent = layer.label;
    byId('legend-unit').textContent = layer.unit;
    byId('legend-detail').textContent = layer.detail;
    byId('legend-bar').style.background = 'linear-gradient(to right,' + layer.colors
      .map((color, index) => color + ' ' + index * 20 + '% ' + (index + 1) * 20 + '%').join(',') + ')';
    byId('legend-values').replaceChildren(...layer.stops.map((stop, index) => {
      const label = document.createElement('span');
      label.textContent = '≥' + stop;
      if (!index && (state.layer === 'temperature' || state.layer === 'pressure')) label.textContent = '<' + layer.stops[1];
      return label;
    }));
  }

  function updateReadout() {
    const position = { lon: state.place.longitude, lat: state.place.latitude };
    const readout = byId('map-value');
    const coords = byId('grid-coordinate');
    coords.textContent = '';
    if (!inBounds(position)) {
      readout.textContent = '所选地点在地图覆盖区外';
      return;
    }
    if (!state.times.length) {
      readout.textContent = '暂无网格预报';
      return;
    }
    const index = pointIndex(position);
    const layer = layers[state.layer];
    const value = valueAt(index, layer.key);
    const direction = valueAt(index, 'wind_direction_10m');
    const available = Number.isFinite(value) && (state.layer !== 'wind' || Number.isFinite(direction));
    readout.textContent = available ? format(value, ' ' + layer.unit) : '该网格点缺测';
    if (available && state.layer === 'wind') readout.textContent += ' · 来向 ' + format(direction, '°');
    coords.textContent = '最近采样点 ' + coordsLabel(points[index]);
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
    updateReadout();
    scheduleDraw();
  }

  function parseGrid(response) {
    if (!Array.isArray(response)) throw Error('网格预报格式异常');
    const validTimes = response.map(point => point?.hourly?.time).find(times =>
      times?.length === 49 && times.every((time, i) => Number.isFinite(Date.parse(time + 'Z'))
        && (!i || Date.parse(time + 'Z') - Date.parse(times[i - 1] + 'Z') === hour)));
    if (!validTimes) throw Error('预报时次缺失');
    const grid = [];
    for (const entry of response) {
      if (!Number.isFinite(entry?.longitude) || !Number.isFinite(entry?.latitude)) continue;
      const index = pointIndex({ lon: entry.longitude, lat: entry.latitude });
      const point = points[index];
      if (!point || Math.abs(point.lon - entry.longitude) > .4 || Math.abs(point.lat - entry.latitude) > .4) continue;
      const hourly = entry.hourly;
      if (hourly?.time?.length !== validTimes.length || !hourly.time.every((time, i) => time === validTimes[i])) continue;
      grid[index] = hourly;
    }
    if (!grid.some(point => fields.some(key => point[key]?.some(Number.isFinite)))) throw Error('未收到可用的网格值');
    return { times: validTimes.map(time => Date.parse(time + 'Z')), grid };
  }

  let baseFailed = false;
  let gridMessage = '';
  function mapStatus() {
    byId('map-status').textContent = [baseFailed ? '海岸线加载失败。' : '', gridMessage].filter(Boolean).join(' ');
  }

  async function loadLand() {
    try {
      const response = await fetch('./land.json', { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const land = await response.json();
      if (!Array.isArray(land.rings) || !land.rings.length) throw Error('海岸线缺失');
      state.rings = land.rings;
      baseFailed = false;
      scheduleDraw();
    } catch {
      baseFailed = true;
    }
    mapStatus();
  }

  async function loadGrid() {
    const retry = byId('retry-map');
    retry.hidden = true;
    gridMessage = '正在获取 135 点网格预报…';
    mapStatus();
    try {
      const response = await fetchJson(forecastUrl, {
        latitude: points.map(point => point.lat), longitude: points.map(point => point.lon),
        hourly: fields.join(','), timezone: 'GMT', forecast_hours: 49, models: 'dwd_icon_global',
        cell_selection: 'nearest', wind_speed_unit: 'kmh',
      }, null, 24000);
      Object.assign(state, parseGrid(response));
      setTimeIndex(0);
      byId('timeline-labels').replaceChildren(...[0, 24, 48].map(index => {
        const label = document.createElement('span');
        label.textContent = chinaTime.format(state.times[index]);
        return label;
      }));
      byId('retrieved-time').textContent = '网格数据获取于 ' + chinaTime.format(Date.now()) + '（北京时间）。';
      gridMessage = '';
    } catch (error) {
      gridMessage = error.status === 429 ? '预报服务限流，请稍后重试。' : '网格预报加载失败，请重试。';
      retry.hidden = false;
      setTimeIndex(0);
    }
    mapStatus();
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
    if (!inBounds(point)) {
      gridMessage = '请选择虚线框内的地点。';
      mapStatus();
      return;
    }
    if (gridMessage === '请选择虚线框内的地点。') {
      gridMessage = '';
      mapStatus();
    }
    const city = popularCities.find(city => {
      const distance = Math.hypot(city.longitude - point.lon, city.latitude - point.lat) * scale();
      return distance <= 7;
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
    state.layer = button.dataset.layer;
    for (const candidate of byId('layer-list').querySelectorAll('button')) {
      candidate.setAttribute('aria-pressed', String(candidate === button));
    }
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
  byId('retry-place').addEventListener('click', () => selectPlace(state.place));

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
    moveView(drag.view.lon - dx / scale(), drag.view.lat + dy / scale());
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
    switch (event.key) {
      case 'ArrowLeft': moveView(lon - delta, lat); break;
      case 'ArrowRight': moveView(lon + delta, lat); break;
      case 'ArrowUp': moveView(lon, lat + delta); break;
      case 'ArrowDown': moveView(lon, lat - delta); break;
      case '+': case '=': zoomAt(1.4); break;
      case '-': zoomAt(1 / 1.4); break;
      case 'Enter': selectPoint({ lon, lat }); break;
      default: return;
    }
    event.preventDefault();
  });
  new ResizeObserver(resize).observe(map);
  updateLegend();
  loadLand();
  loadGrid();
  selectPlace(state.place);
})();
