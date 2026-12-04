// Today's weather for a rough location, from Open-Meteo (free, no API key).
// Only the location rounded to 0.1 degrees (about 10 km) ever leaves the server.

import { describeWeather } from './engine/recommend.js';

const URL_BASE = process.env.WEATHER_URL || 'https://api.open-meteo.com/v1/forecast';

/** Returns a weather lookup: (lat, lon, day) -> description or null. */
export function createWeather({ cache, fetchImpl = fetch, timeoutMs = 2500 } = {}) {
  return async function weatherFor(lat, lon, day) {
    const key = `wx:${lat.toFixed(1)}:${lon.toFixed(1)}:${day}`;
    const hit = await cache.get(key);
    if (hit) return hit.none ? null : hit;
    try {
      const url = new URL(URL_BASE);
      url.search = new URLSearchParams({
        latitude: lat.toFixed(1),
        longitude: lon.toFixed(1),
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        timezone: 'auto',
        start_date: day,
        end_date: day,
      });
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`weather ${res.status}`);
      const d = (await res.json()).daily;
      const w = describeWeather({
        code: d.weather_code[0],
        tMax: d.temperature_2m_max[0],
        tMin: d.temperature_2m_min[0],
        precip: d.precipitation_probability_max[0] ?? 0,
      });
      await cache.set(key, w, 6 * 3600);
      return w;
    } catch {
      // Picks work without weather; don't retry on every request.
      await cache.set(key, { none: true }, 15 * 60);
      return null;
    }
  };
}
