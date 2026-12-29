'use strict';

const weatherData = (() => {
  const forecastUrl = 'https://api.open-meteo.com/v1/forecast';
  const geocodingUrl = 'https://geocoding-api.open-meteo.com/v1/search';
  const popularCities = [
    { name: '北京', aliases: ['Beijing', '北京市'], latitude: 39.9075, longitude: 116.3972 },
    { name: '上海', aliases: ['Shanghai', '上海市'], latitude: 31.2222, longitude: 121.4581 },
    { name: '广州', aliases: ['Guangzhou', '广州市'], admin1: '广东省', latitude: 23.1167, longitude: 113.25 },
    { name: '深圳', aliases: ['Shenzhen', '深圳市'], admin1: '广东省', latitude: 22.5455, longitude: 114.0683 },
    { name: '成都', aliases: ['Chengdu', '成都市'], admin1: '四川省', latitude: 30.6667, longitude: 104.0667 },
    { name: '杭州', aliases: ['Hangzhou', '杭州市'], admin1: '浙江省', latitude: 30.2937, longitude: 120.1614 },
  ].map(city => ({ ...city, country: '中国' }));

  const conditions = {
    0: ['晴', 'sun'], 1: ['大致晴朗', 'partly'], 2: ['局部多云', 'partly'], 3: ['阴', 'cloudy'],
    45: ['雾', 'fog'], 48: ['雾凇', 'fog'],
    51: ['小毛毛雨', 'rain'], 53: ['毛毛雨', 'rain'], 55: ['强毛毛雨', 'rain'],
    56: ['小冻毛毛雨', 'rain'], 57: ['强冻毛毛雨', 'rain'],
    61: ['小雨', 'rain'], 63: ['中雨', 'rain'], 65: ['大雨', 'rain'],
    66: ['小冻雨', 'rain'], 67: ['强冻雨', 'rain'],
    71: ['小雪', 'snow'], 73: ['中雪', 'snow'], 75: ['大雪', 'snow'], 77: ['雪粒', 'snow'],
    80: ['小阵雨', 'rain'], 81: ['中阵雨', 'rain'], 82: ['强阵雨', 'rain'],
    85: ['小阵雪', 'snow'], 86: ['强阵雪', 'snow'],
    95: ['雷暴', 'storm'], 96: ['雷暴伴冰雹', 'storm'], 99: ['强雷暴伴冰雹', 'storm'],
  };
  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
  const weekdays = new Intl.DateTimeFormat('zh-CN', { weekday: 'short', timeZone: 'UTC' });

  function format(value, unit, rounded = false) {
    if (!Number.isFinite(value)) return '—';
    const amount = rounded ? Math.round(value) : value;
    return number.format(amount === 0 ? 0 : amount) + unit;
  }

  function locationLabel(city) {
    return [city.admin1, city.country].filter((part, index, parts) => part && part !== city.name && parts.indexOf(part) === index).join(' · ');
  }

  function conditionFor(code, isDay = 1) {
    const [label, icon] = conditions[code] ?? ['天气未知', 'cloudy'];
    if (isDay === 0 && code === 0) return [label, 'night'];
    if (isDay === 0 && (code === 1 || code === 2)) return [label, 'partly night'];
    return [label, icon];
  }

  async function fetchJson(endpoint, params, controller, timeout = 8000) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(params);
    const deadline = AbortSignal.timeout(timeout);
    const signal = controller ? AbortSignal.any([controller.signal, deadline]) : deadline;
    const response = await fetch(url, { signal });
    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async function fetchLocationWeather(city, controller) {
    const weather = await fetchJson(forecastUrl, {
      latitude: city.latitude, longitude: city.longitude, timezone: 'auto', forecast_days: '8',
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl,precipitation',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min',
    }, controller);
    const dailyFields = ['time', 'weather_code', 'temperature_2m_max', 'temperature_2m_min'];
    if (typeof weather.current?.time !== 'string'
        || !dailyFields.every(key => Array.isArray(weather.daily?.[key]) && weather.daily[key].length >= 8)) {
      throw new Error('天气数据不完整');
    }
    return weather;
  }

  function localCities(query) {
    const normalized = query.toLowerCase();
    return popularCities.filter(city => [city.name, ...city.aliases].some(name => name.toLowerCase().includes(normalized)));
  }

  function matchesCity(first, second) {
    return first.country === second.country
      && Math.abs(first.latitude - second.latitude) < .3
      && Math.abs(first.longitude - second.longitude) < .3
      && first.name === second.name;
  }

  async function searchCities(query, controller) {
    const data = await fetchJson(geocodingUrl, {
      name: query, count: '8', language: 'zh', format: 'json',
    }, controller);
    const remote = (data.results ?? []).filter(city => city.name && Number.isFinite(city.latitude) && Number.isFinite(city.longitude));
    return [...remote, ...localCities(query).filter(city => !remote.some(result => matchesCity(result, city)))];
  }

  return { forecastUrl, popularCities, weekdays, format, locationLabel, conditionFor, fetchJson, fetchLocationWeather, localCities, searchCities };
})();
