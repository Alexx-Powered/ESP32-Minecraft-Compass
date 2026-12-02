// The campus center is a navigation aid derived from the project's Beihang example.
const campus = { name: '北京航空航天大学（学院路校区）', detail: '北京 · 海淀区', point: [116.3414, 39.9802] };
const campusTerms = ['北航', '北京航空航天大学', 'beihang', '学院路校区'];
const cache = new Map();

export function localPlaces(input) {
  const q = input.trim().toLowerCase();
  if (!q) return [];
  const pair = q.match(/^\[?\s*([+-]?\d+(?:\.\d+)?)\s*[,，\s]\s*([+-]?\d+(?:\.\d+)?)\s*\]?$/);
  if (pair) {
    const point = pair.slice(1).map(Number);
    if (Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90)
      throw new Error('请按经度、纬度输入，范围分别为 ±180°、±90°。');
    return [{ name: '输入的坐标', detail: point.join(', '), point }];
  }
  return campus.name.includes(q) || campusTerms.some(t => t === q) ? [campus] : [];
}

export async function findPlaces(input, endpoint, signal) {
  const q = input.trim();
  const local = localPlaces(q);
  if (!q || local.length || !endpoint) return local;
  if (cache.has(q)) return cache.get(q);
  // Search only on explicit submission. No per-keystroke requests or background retries.
  const url = new URL(endpoint);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', '6');
  const res = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'strict-origin' });
  if (!res.ok) throw new Error('地点服务暂不可用。可以输入经纬度，或移动地图继续绘制。');
  const data = await res.json();
  if (!Array.isArray(data.features)) throw new Error('地点服务返回了无法识别的数据。');
  const places = data.features.filter(f => f?.geometry?.type === 'Point' &&
    f.geometry.coordinates?.length === 2 && f.geometry.coordinates.every(Number.isFinite) &&
    Math.abs(f.geometry.coordinates[0]) <= 180 && Math.abs(f.geometry.coordinates[1]) <= 90)
    .map(f => {
      const p = f.properties || {};
      return { name: p.name || p.street || q,
        detail: [...new Set([p.city, p.district, p.state, p.country].filter(Boolean))].join(' · '),
        point: f.geometry.coordinates };
    });
  if (cache.size >= 40) cache.delete(cache.keys().next().value);
  cache.set(q, places);
  return places;
}
