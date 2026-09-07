import { writeFile, mkdir } from 'node:fs/promises';

// Regional example coordinates. These are not the address of the modelled home.
const seasons = { winter: '2025-01-15', spring: '2025-04-15', summer: '2025-07-15', autumn: '2025-09-07' };
const get = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  return response.json();
};
await mkdir('public/data', { recursive: true });
for (const [season, date] of Object.entries(seasons)) {
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 16);
  const end = new Date(`${date}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  const params = new URLSearchParams({
    latitude: '56.66', longitude: '16.36', start_date: start.toISOString().slice(0, 10),
    end_date: end.toISOString().slice(0, 10), timezone: 'Europe/Stockholm', timeformat: 'unixtime',
    hourly: 'temperature_2m,cloud_cover,shortwave_radiation,global_tilted_irradiance,wind_speed_10m,precipitation',
    daily: 'sunrise,sunset', tilt: '35', azimuth: '0',
  });
  const weatherUrl = `https://archive-api.open-meteo.com/v1/archive?${params}`;
  const weather = await get(weatherUrl);
  const priceUrls = Array.from({ length: 3 }, (_, i) => {
    const day = new Date(`${date}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + i);
    const iso = day.toISOString().slice(0, 10);
    return `https://www.elprisetjustnu.se/api/v1/prices/${iso.slice(0, 4)}/${iso.slice(5)}_SE4.json`;
  });
  const prices = (await Promise.all(priceUrls.map(get))).flat();
  if (weather.hourly.time.length < 19 * 24 || prices.length < 72) throw new Error('Incomplete data');
  const data = { season, date, region: 'Kalmar, SE4', latitude: 56.66, longitude: 16.36,
    retrievedAt: new Date().toISOString(), weatherUrl, priceUrls,
    weatherKind: 'Historical reanalysis, not measurements at the house or forecasts issued at that time.',
    radiationInterval: 'Hourly mean over preceding hour; simulation maps each value to that preceding interval.',
    roofAssumption: '35 degree slope facing south; geometry has not been surveyed.',
    priceKind: 'SEK/kWh excluding VAT, taxes and fees. Example import adders live in app configuration.',
    attribution: { weather: 'Weather data by Open-Meteo.com (CC BY 4.0), ECMWF ERA5 / IFS', prices: 'Elprisetjustnu.se / ENTSO-E' },
    weather, prices };
  await writeFile(`public/data/${season}.json`, `${JSON.stringify(data)}\n`);
  console.log(`${season}: ${weather.hourly.time.length} weather hours, ${prices.length} price intervals`);
}
