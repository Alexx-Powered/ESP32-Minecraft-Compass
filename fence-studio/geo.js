const GENERAL_MAX_VERTICES = 1000;
const DEVICE_MAX_VERTICES = 16;
const DEVICE_MAX_JSON_BYTES = 3072;
const DEVICE_MAX_SPAN = 2;
const EARTH_RADIUS_METERS = 6_371_008.8;
const DEG_TO_RAD = Math.PI / 180;
const utf8 = new TextEncoder();

function readPoint(point) {
  if (!Array.isArray(point) || point.length !== 2 ||
      !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
      point[0] < -180 || point[0] > 180 || point[1] < -90 || point[1] > 90) {
    throw new Error('坐标必须是有效的 WGS84 [经度, 纬度]，经度 −180～180，纬度 −90～90。');
  }
  return [point[0], point[1]];
}

function roundCoordinate(value, decimals) {
  const rounded = Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function readName(name, fallback, maxBytes = Infinity) {
  if (name !== undefined && name !== null && typeof name !== 'string') {
    throw new Error('名称必须是文本。');
  }
  const trimmed = name?.trim() || fallback;
  if (!trimmed) throw new Error('名称不能为空。');
  if (utf8.encode(trimmed).byteLength > maxBytes) {
    throw new Error(`名称最多 ${maxBytes} 个 UTF-8 字节。`);
  }
  return trimmed;
}

const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

function signedArea(points) {
  const [originLng, originLat] = points[0];
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += (a[0] - originLng) * (b[1] - originLat) -
      (b[0] - originLng) * (a[1] - originLat);
  }
  return area / 2;
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) -
    (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(p, q, r, epsilon = 1e-14) {
  return r[0] >= Math.min(p[0], q[0]) - epsilon &&
    r[0] <= Math.max(p[0], q[0]) + epsilon &&
    r[1] >= Math.min(p[1], q[1]) - epsilon &&
    r[1] <= Math.max(p[1], q[1]) + epsilon;
}

function intersects(a, b, c, d) {
  const epsilon = 1e-14;
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (Math.abs(o1) < epsilon && onSegment(a, b, c)) return true;
  if (Math.abs(o2) < epsilon && onSegment(a, b, d)) return true;
  if (Math.abs(o3) < epsilon && onSegment(c, d, a)) return true;
  if (Math.abs(o4) < epsilon && onSegment(c, d, b)) return true;
  const opposite = (left, right) => (left < -epsilon && right > epsilon) ||
    (left > epsilon && right < -epsilon);
  return opposite(o1, o2) && opposite(o3, o4);
}

function validateSimpleRing(ring) {
  if (ring.length < 3) throw new Error('围栏至少需要 3 个不同的顶点。');
  if (ring.length > GENERAL_MAX_VERTICES) {
    throw new Error(`通用围栏最多支持 ${GENERAL_MAX_VERTICES} 个顶点。`);
  }
  for (let i = 0; i < ring.length; i += 1) {
    const nextI = (i + 1) % ring.length;
    if (Math.abs(ring[i][0] - ring[nextI][0]) > 180) {
      throw new Error('暂不支持跨越国际日期变更线的围栏。');
    }
    for (let j = i + 1; j < ring.length; j += 1) {
      const nextJ = (j + 1) % ring.length;
      if (j === i + 1 || (i === 0 && j === ring.length - 1)) continue;
      if (intersects(ring[i], ring[nextI], ring[j], ring[nextJ])) {
        throw new Error('围栏边界相交或重叠，请调整顶点。');
      }
    }
  }
  if (Math.abs(signedArea(ring)) < 1e-12) {
    throw new Error('围栏面积为零或过小，请调整顶点。');
  }
}

function generalRing(points) {
  if (!Array.isArray(points)) throw new Error('围栏顶点必须是数组。');
  const rounded = points.map(point => readPoint(point).map(value => roundCoordinate(value, 7)));
  const ring = rounded.filter((point, index) => index === 0 || !samePoint(point, rounded[index - 1]));
  if (ring.length > 1 && samePoint(ring[0], ring[ring.length - 1])) ring.pop();
  validateSimpleRing(ring);
  return ring;
}

function toMicrodegrees(value) {
  const scaled = Math.abs(value) * 1_000_000;
  return Math.sign(value) * Math.floor(scaled + 0.5);
}

function exactOrient(a, b, c) {
  const abLng = BigInt(b[0] - a[0]);
  const abLat = BigInt(b[1] - a[1]);
  const acLng = BigInt(c[0] - a[0]);
  const acLat = BigInt(c[1] - a[1]);
  return abLng * acLat - abLat * acLng;
}

function exactOnSegment(p, q, r) {
  return r[0] >= Math.min(p[0], q[0]) && r[0] <= Math.max(p[0], q[0]) &&
    r[1] >= Math.min(p[1], q[1]) && r[1] <= Math.max(p[1], q[1]);
}

function exactSegmentsIntersect(a, b, c, d) {
  const o1 = exactOrient(a, b, c);
  const o2 = exactOrient(a, b, d);
  const o3 = exactOrient(c, d, a);
  const o4 = exactOrient(c, d, b);
  if (o1 === 0n && exactOnSegment(a, b, c)) return true;
  if (o2 === 0n && exactOnSegment(a, b, d)) return true;
  if (o3 === 0n && exactOnSegment(c, d, a)) return true;
  if (o4 === 0n && exactOnSegment(c, d, b)) return true;
  const opposite = (left, right) => (left < 0n && right > 0n) || (left > 0n && right < 0n);
  return opposite(o1, o2) && opposite(o3, o4);
}

function exactDoubleArea(ring) {
  let area = 0n;
  for (let i = 0; i < ring.length; i += 1) {
    const next = (i + 1) % ring.length;
    area += BigInt(ring[i][0]) * BigInt(ring[next][1]) -
      BigInt(ring[next][0]) * BigInt(ring[i][1]);
  }
  return area;
}

function deviceRing(points) {
  if (!Array.isArray(points)) throw new Error('围栏顶点必须是数组。');
  const source = points.map(readPoint);
  if (source.length > 1 && samePoint(source[0], source[source.length - 1])) source.pop();
  if (source.length < 3 || source.length > DEVICE_MAX_VERTICES) {
    throw new Error(`设备围栏需要 3～${DEVICE_MAX_VERTICES} 个不同顶点；当前为 ${source.length} 个。`);
  }

  const exported = source.map(point => point.map(value => roundCoordinate(value, 7)));
  const microdegrees = exported.map(point => point.map(toMicrodegrees));
  const unique = new Set(microdegrees.map(point => `${point[0]},${point[1]}`));
  if (unique.size !== microdegrees.length) {
    throw new Error('围栏顶点重复或精度取整后重合，请调整顶点。');
  }

  const longitudes = microdegrees.map(point => point[0]);
  const latitudes = microdegrees.map(point => point[1]);
  const exportedLongitudes = exported.map(point => point[0]);
  const exportedLatitudes = exported.map(point => point[1]);
  const longitudeSpan = Math.max(...longitudes) - Math.min(...longitudes);
  const latitudeSpan = Math.max(...latitudes) - Math.min(...latitudes);
  const exportedLongitudeSpan = Math.max(...exportedLongitudes) - Math.min(...exportedLongitudes);
  const exportedLatitudeSpan = Math.max(...exportedLatitudes) - Math.min(...exportedLatitudes);
  if (longitudeSpan === 0 || latitudeSpan === 0) throw new Error('围栏必须有面积。');
  if (exportedLongitudeSpan > DEVICE_MAX_SPAN || exportedLatitudeSpan > DEVICE_MAX_SPAN) {
    throw new Error('设备前端要求围栏的经度和纬度跨度都不能超过 2°。');
  }
  if (longitudeSpan > DEVICE_MAX_SPAN * 1_000_000 ||
      latitudeSpan > DEVICE_MAX_SPAN * 1_000_000) {
    throw new Error('设备围栏的经度和纬度跨度都不能超过 2°。');
  }

  const area = exactDoubleArea(microdegrees);
  if (area === 0n) throw new Error('围栏面积为零，请调整顶点。');
  for (let i = 0; i < microdegrees.length; i += 1) {
    const nextI = (i + 1) % microdegrees.length;
    for (let j = i + 1; j < microdegrees.length; j += 1) {
      const nextJ = (j + 1) % microdegrees.length;
      if (j === i + 1 || (i === 0 && j === microdegrees.length - 1)) continue;
      if (exactSegmentsIntersect(microdegrees[i], microdegrees[nextI], microdegrees[j], microdegrees[nextJ])) {
        throw new Error('围栏边界相交或重叠，设备无法接受该多边形。');
      }
    }
  }

  if (area < 0n) exported.reverse();
  return exported;
}

function makeFeature(name, geometry, source) {
  return {
    type: 'Feature',
    properties: {
      name,
      enabled: true,
      coordinateSystem: 'WGS84',
      source,
      mapProvider: 'OpenStreetMap',
    },
    geometry,
  };
}

function assertDevicePayloadSize(feature) {
  if (utf8.encode(JSON.stringify(feature)).byteLength > DEVICE_MAX_JSON_BYTES) {
    throw new Error(`设备 GeoJSON 必须不超过 ${DEVICE_MAX_JSON_BYTES} 字节；请缩短名称或精简围栏。`);
  }
}

/** Create a standards-oriented WGS84 Polygon Feature for general use (up to 1000 vertices). */
export function makeGeneralFence(points, name = '未命名围栏') {
  const ring = generalRing(points);
  const label = readName(name, '未命名围栏');
  if (signedArea(ring) < 0) ring.reverse();
  const area = Math.round(areaSquareMeters(ring) * 100) / 100;
  ring.push([...ring[0]]);
  const feature = makeFeature(label, { type: 'Polygon', coordinates: [ring] }, 'manual-drawing');
  feature.properties.areaSquareMeters = area;
  return feature;
}

/** Create the stricter 3–16 vertex Feature accepted by the ESP32 configuration endpoint. */
export function makeFence(points, name = '围栏') {
  const ring = deviceRing(points);
  const label = readName(name, '围栏', 128);
  const area = Math.round(areaSquareMeters(ring) * 100) / 100;
  ring.push([...ring[0]]);
  const feature = makeFeature(label, { type: 'Polygon', coordinates: [ring] }, 'manual-drawing');
  feature.properties.areaSquareMeters = area;
  assertDevicePayloadSize(feature);
  return feature;
}

/** Create a WGS84 Point Feature accepted by the ESP32 Target endpoint. */
export function makeTarget(point, name = 'Target') {
  const position = readPoint(point).map(value => roundCoordinate(value, 7));
  const label = readName(name, 'Target', 128);
  const feature = makeFeature(label, { type: 'Point', coordinates: position }, 'manual-placement');
  feature.properties.role = 'Target';
  assertDevicePayloadSize(feature);
  return feature;
}

/** Approximate spherical area of a WGS84 polygon in square metres. */
export function areaSquareMeters(points) {
  if (!Array.isArray(points)) throw new Error('围栏顶点必须是数组。');
  const ring = points.map(readPoint);
  if (ring.length > 1 && samePoint(ring[0], ring[ring.length - 1])) ring.pop();
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += (b[0] - a[0]) * DEG_TO_RAD *
      (2 + Math.sin(a[1] * DEG_TO_RAD) + Math.sin(b[1] * DEG_TO_RAD));
  }
  return Math.abs(sum) * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS / 2;
}
