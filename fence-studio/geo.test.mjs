import test from 'node:test';
import assert from 'node:assert/strict';
import { areaSquareMeters, makeFence, makeGeneralFence, makeTarget } from './geo.js';
import { StudioMap } from './map.js';
import { BasemapController, basemapUrls } from './basemap.js';
import { DEFAULT_STYLE, STYLE_IDS } from './styles.js';

const square = [[116.32, 40], [116.33, 40], [116.33, 40.01], [116.32, 40.01]];

test('general export is a closed counterclockwise WGS84 RFC Polygon', () => {
  const feature = makeGeneralFence([...square].reverse(), '  园区  ');
  const ring = feature.geometry.coordinates[0];
  assert.equal(feature.type, 'Feature');
  assert.equal(feature.properties.name, '园区');
  assert.equal(feature.properties.coordinateSystem, 'WGS84');
  assert.ok(feature.properties.areaSquareMeters > 900_000);
  assert.ok(Math.abs(areaSquareMeters(square) - feature.properties.areaSquareMeters) < 2);
  assert.equal(feature.geometry.type, 'Polygon');
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], ring.at(-1));
  assert.equal('crs' in feature, false);
  assert.ok(ring.reduce((sum, a, index) => {
    const b = ring[(index + 1) % ring.length];
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0) > 0);
  assert.deepEqual(ring[0], [...square[0]].map(value => Number(value.toFixed(7))));
});

test('general export retains support for 1000 vertices and rejects the 1001st', () => {
  const circle = count => Array.from({ length: count }, (_, index) => {
    const angle = 2 * Math.PI * index / count;
    return [116.3 + Math.cos(angle) * 0.01, 40 + Math.sin(angle) * 0.01];
  });
  const feature = makeGeneralFence(circle(1000));
  assert.equal(feature.geometry.coordinates[0].length, 1001);
  assert.throws(() => makeGeneralFence(circle(1001)), /1000/);
});

test('general validation rejects invalid coordinates, crossings and dateline edges', () => {
  for (const points of [
    [], square.slice(0, 2),
    [[116, 40], [116.1, 40], [116.2, 40]],
    [square[0], square[2], square[1], square[3]],
    [[NaN, 40], ...square], [[181, 40], ...square],
    [[179.5, 10], [-179.5, 10], [-179.5, 11], [179.5, 11]],
  ]) {
    assert.throws(() => makeGeneralFence(points));
  }
});

test('device export accepts only a valid 3–16 point, 2 degree fence', () => {
  const feature = makeFence([...square, square[0]], '设备围栏');
  assert.equal(feature.type, 'Feature');
  assert.equal(feature.properties.name, '设备围栏');
  assert.equal(feature.properties.enabled, true);
  assert.equal(feature.properties.coordinateSystem, 'WGS84');
  assert.equal(feature.geometry.type, 'Polygon');
  assert.equal(feature.geometry.coordinates.length, 1);
  assert.equal(feature.geometry.coordinates[0].length, 5);
  assert.deepEqual(feature.geometry.coordinates[0][0], feature.geometry.coordinates[0].at(-1));

  const circle = count => Array.from({ length: count }, (_, index) => {
    const angle = 2 * Math.PI * index / count;
    return [116.3 + Math.cos(angle) * 0.01, 40 + Math.sin(angle) * 0.01];
  });
  assert.equal(makeFence(circle(16)).geometry.coordinates[0].length, 17);
  assert.throws(() => makeFence(circle(17)), /16/);
  assert.throws(() => makeFence([[0, 0], [2.000001, 0], [2.000001, 1], [0, 1]]), /2°/);
  assert.throws(() => makeFence([[0, 0], [2.0000002, 0], [2.0000002, 1], [0, 1]]), /前端/);
  assert.throws(() => makeFence([[0, 0], [2, 2], [0, 2], [1, 0]]), /相交/);
  assert.throws(() => makeFence([[0, 0], [1, 0]]), /3～16/);
});

test('Target is a hardware-compatible WGS84 Point Feature', () => {
  const feature = makeTarget([116.4040004, 39.9150004], '  集合点  ');
  assert.equal(feature.type, 'Feature');
  assert.equal(feature.geometry.type, 'Point');
  assert.deepEqual(feature.geometry.coordinates, [116.4040004, 39.9150004]);
  assert.equal(feature.properties.name, '集合点');
  assert.equal(feature.properties.role, 'Target');
  assert.equal(feature.properties.coordinateSystem, 'WGS84');
  assert.equal(feature.properties.enabled, true);
  assert.equal('crs' in feature, false);
  assert.deepEqual(JSON.parse(JSON.stringify(feature)), feature);
  assert.throws(() => makeTarget([181, 40]), /WGS84/);
  assert.throws(() => makeTarget([116, 40, 0]), /WGS84/);
  assert.throws(() => makeTarget([116, 40], '名'.repeat(43)), /128/);
});

test('device fence rejects duplicate microdegree vertices and overlong names', () => {
  assert.throws(() => makeFence([[0, 0], [1, 0], [1, 1], [0.0000001, 0]]), /重合/);
  assert.throws(() => makeFence(square, '名'.repeat(43)), /128/);
});

test('device export preserves seven-decimal WGS84 values while validating at E6 precision', () => {
  const points = [
    [116.3200004, 40.0000004], [116.3300004, 40.0000004],
    [116.3300004, 40.0100004], [116.3200004, 40.0100004],
  ];
  const feature = makeFence(points);
  assert.ok(feature.geometry.coordinates[0].some(([lng, lat]) => lng === 116.3200004 && lat === 40.0000004));
  assert.ok(Number.isFinite(feature.properties.areaSquareMeters));
  assert.throws(() => makeFence([[0, 0], [1, 0], [1, 1], [0.0000001, 0]]), /重合/);
});

class Evented {
  listeners = new Map();

  on(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(callback);
    return this;
  }

  off(name, callback) {
    this.listeners.get(name)?.delete(callback);
    return this;
  }

  fire(name, event = {}) {
    for (const callback of this.listeners.get(name) || []) {
      callback({ ...event, target: event.target || this });
    }
    return this;
  }
}

class FakeLayer extends Evented {
  constructor(position, options = {}) {
    super();
    this.position = position;
    this.options = options;
  }

  addTo(group) {
    this.group = group;
    group.addLayer(this);
    return this;
  }

  remove() {
    this.group?.removeLayer?.(this);
    this.removed = true;
    return this;
  }

  getLatLng() {
    return { lat: this.position[0], lng: this.position[1] };
  }

  setLatLng(position) {
    this.position = position;
    return this;
  }
}

class FakeGroup {
  layers = [];

  addTo(map) {
    map.addLayer(this);
    return this;
  }

  addLayer(layer) {
    layer.group = this;
    this.layers.push(layer);
    return this;
  }

  removeLayer(layer) {
    this.layers = this.layers.filter(item => item !== layer);
    return this;
  }

  clearLayers() {
    this.layers = [];
    return this;
  }
}

class FakeMap extends Evented {
  layers = [];
  center = { lat: 0, lng: 0 };
  zoom = 0;
  doubleClickZoom = {
    active: true,
    enabled() { return this.active; },
    disable() { this.active = false; },
    enable() { this.active = true; },
  };
  attributions = new Set();
  attributionControl = {
    addAttribution: value => this.attributions.add(value),
    removeAttribution: value => this.attributions.delete(value),
  };

  setView([lat, lng], zoom) {
    this.center = { lat, lng };
    this.zoom = zoom;
    return this;
  }

  getCenter() { return this.center; }
  addLayer(layer) { layer.group = this; this.layers.push(layer); return this; }
  removeLayer(layer) {
    if (this.layers.includes(layer)) layer.onRemove?.(this);
    this.layers = this.layers.filter(item => item !== layer);
    return this;
  }
  hasLayer(layer) { return this.layers.includes(layer); }
  fitBounds(bounds, options) { this.bounds = bounds; this.fitOptions = options; }
  latLngToContainerPoint([lat, lng]) { return { x: lng * 100, y: lat * 100 }; }
  remove() { this.removed = true; }
}

function makeFakeLeaflet() {
  let lastMap;
  const tiles = [];
  const L = {
    map: () => (lastMap = new FakeMap()),
    tileLayer: (url, options) => {
      const tile = new FakeLayer(null, { url, ...options });
      tiles.push(tile);
      return tile;
    },
    layerGroup: () => new FakeGroup(),
    polygon: (points, options) => new FakeLayer(points, options),
    polyline: (points, options) => new FakeLayer(points, options),
    circleMarker: (point, options) => new FakeLayer(point, options),
    marker: (point, options) => new FakeLayer(point, options),
    divIcon: options => options,
    latLngBounds: points => points,
    control: { scale: () => ({ addTo() {} }) },
  };
  return { L, get map() { return lastMap; }, get tile() { return tiles.at(-1); }, tiles };
}

const unavailableModules = () => ({ maplibre: { supported: () => false }, maplibreGL: () => null });

test('StudioMap falls back to the OSM policy URL, preserves geometry, and places target at center', async t => {
  const previousWindow = globalThis.window;
  const leaflet = makeFakeLeaflet();
  globalThis.window = { L: leaflet.L };
  t.after(() => { globalThis.window = previousWindow; });

  const states = [];
  const messages = [];
  const container = { addEventListener() {}, removeEventListener() {} };
  const controller = new StudioMap(container, state => states.push(state), message => messages.push(message), {
    basemapOptions: { loadModules: unavailableModules },
  });
  t.after(() => controller.destroy());
  await controller.basemap.ready;

  assert.deepEqual(leaflet.map.center, { lat: 39.9802, lng: 116.3414 });
  assert.equal(leaflet.map.zoom, 16);
  assert.equal(leaflet.tile.options.url, basemapUrls.osmTiles);
  assert.match(leaflet.tile.options.attribution, /OpenStreetMap contributors/);
  assert.equal(states[0].mode, 'idle');
  assert.deepEqual(controller.centerPoint(), [116.3414, 39.9802]);

  assert.equal(controller.setPolygon(square), true);
  const source = structuredClone(states.at(-1).points);
  controller.place();
  assert.equal(controller.addPointAtCenter(), true);
  assert.equal(states.at(-1).mode, 'idle');
  assert.deepEqual(states.at(-1).target, [116.3414, 39.9802]);
  assert.deepEqual(states.at(-1).points, source);
  controller.locate(116.2,40.1,18);
  controller.place();
  assert.deepEqual(controller.centerPoint(),[116.2,40.1]);
  assert.equal(leaflet.map.zoom,18);
  controller.locate(116.7,40.4,18);
  assert.equal(states.at(-1).tool,'target');
  assert.equal(controller.cancel(),false);
  assert.deepEqual(states.at(-1).target,[116.3414,39.9802]);
  leaflet.map.fire('click',{latlng:{lng:116.71,lat:40.41}});
  assert.deepEqual(states.at(-1).target,[116.71,40.41]);
  assert.equal(states.at(-1).mode,'idle');

  controller.selectTool('fence');
  leaflet.map.fire('click',{latlng:{lng:116.77,lat:40.44}});
  assert.deepEqual(states.at(-1).target,[116.71,40.41]);
  assert.deepEqual(states.at(-1).points,source);
  controller.draw();
  leaflet.map.fire('click',{latlng:{lng:116.73,lat:40.42}});
  controller.selectTool('target');
  controller.selectTool('fence');
  assert.equal(states.at(-1).mode,'drawing');
  assert.deepEqual(states.at(-1).points,[[116.73,40.42]]);
  assert.deepEqual(states.at(-1).target,[116.71,40.41]);
  assert.equal(controller.committedLayer.layers.length > 0, true);
  assert.equal(controller.cancel(), true);
  assert.deepEqual(states.at(-1).points, source);
  assert.deepEqual(states.at(-1).target, [116.71, 40.41]);
  controller.edit();
  controller.moveVertex(0,[116.321,40.003]);
  controller.selectTool('target');
  leaflet.map.fire('click',{latlng:{lng:116.74,lat:40.43}});
  controller.selectTool('fence');
  assert.equal(states.at(-1).mode,'editing');
  assert.deepEqual(states.at(-1).points[0],[116.321,40.003]);
  assert.equal(controller.undo(),true);
  controller.cancel();
  assert.deepEqual(states.at(-1).points,source);
  assert.deepEqual(states.at(-1).target,[116.74,40.43]);

  assert.equal(controller.fit('target'), true);
  assert.deepEqual(controller.centerPoint(), [116.74, 40.43]);
  assert.equal(controller.locate(116.5, 40, 14), true);
  assert.deepEqual(controller.centerPoint(), [116.5, 40]);

  leaflet.tile.fire('tileerror');
  leaflet.tile.fire('tileerror');
  assert.equal(messages.filter(message => message.includes('标准地图瓦片暂时无法加载')).length, 1);
});

test('StudioMap exposes vertex edits and midpoint click/drag insertion without double insertion', t => {
  const previousWindow = globalThis.window;
  const leaflet = makeFakeLeaflet();
  globalThis.window = { L: leaflet.L };
  t.after(() => { globalThis.window = previousWindow; });

  const states = [];
  const controller = new StudioMap({ addEventListener() {}, removeEventListener() {} }, state => states.push(state), undefined, {
    basemapOptions: { loadModules: unavailableModules },
  });
  t.after(() => controller.destroy());
  controller.setPolygon(square);
  const original = structuredClone(controller.points);
  assert.equal(controller.edit(), true);

  let midpoint = controller.editLayer.layers.find(layer => layer.options.icon?.className === 'studio-map-midpoint');
  midpoint.fire('click');
  assert.equal(controller.points.length, 5);
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.points, original);

  midpoint = controller.editLayer.layers.find(layer => layer.options.icon?.className === 'studio-map-midpoint');
  midpoint.setLatLng([40.006, 116.325]);
  midpoint.fire('dragend');
  midpoint.fire('click');
  assert.equal(controller.points.length, 5);
  assert.deepEqual(controller.points[1], [116.325, 40.006]);

  assert.equal(controller.undo(), true);
  assert.equal(controller.moveVertex(0, [116.3212345, 40.0000004]), true);
  assert.deepEqual(controller.points[0], [116.3212345, 40.0000004]);
  assert.equal(controller.undo(), true);
  assert.equal(controller.deleteVertex(3), true);
  assert.equal(controller.points.length, 3);
  assert.equal(controller.finish(), true);
  assert.equal(states.at(-1).mode, 'idle');
});

class FakeGLMap extends Evented {
  layoutCalls = [];
  styleRequests = [];
  styleOptions = [];
  styleLoaded = false;
  style = { layers: [
    { id: 'place-label', type: 'symbol', layout: { 'text-field': ['get', 'name:latin'] } },
    { id: 'road-shield', type: 'symbol', layout: { 'text-field': ['get', 'ref'] } },
  ] };

  getStyle() { return this.style; }
  isStyleLoaded() { return this.styleLoaded; }
  setLayoutProperty(...args) { this.layoutCalls.push(args); }
  setStyle(url, options) {
    this.styleRequests.push(url);
    this.styleOptions.push(options);
    this.style = { url, layers: this.style?.layers || [] };
    this.styleLoaded = false;
    return this;
  }
  fire(name, event = {}) {
    if (name === 'style.load') this.styleLoaded = true;
    return super.fire(name, event);
  }
}

function fakeMaplibreModules() {
  const glMap = new FakeGLMap();
  const layers = [];
  const workerUrls = [];
  const maplibre = { setWorkerUrl: url => workerUrls.push(url) };
  const maplibreGL = options => {
    const layer = new FakeLayer(null, options);
    layer.addTo = map => { map.addLayer(layer); return layer; };
    layer.getMaplibreMap = () => glMap;
    layers.push(layer);
    return layer;
  };
  return { modules: { maplibre, maplibreGL }, glMap, layers, workerUrls };
}

test('BasemapController loads the default style, keeps Leaflet overlays, and prefers Chinese labels', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const overlay = new FakeGroup().addTo(map);
  const fake = fakeMaplibreModules();
  const styleStates = [];
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onStyleState: state => styleStates.push(state),
    loadModules: async () => fake.modules,
    canUseWebGL2: () => true,
    workerUrl: '/vendor/maplibre-gl-worker.mjs',
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());

  await controller.ready;
  assert.equal(controller.state, 'loading');
  assert.equal(controller.styleId, DEFAULT_STYLE);
  assert.equal(fake.layers[0].options.style, basemapUrls.openFreeMapStyles[DEFAULT_STYLE]);
  assert.deepEqual(styleStates[0], { styleId: DEFAULT_STYLE, state: 'loading' });
  assert.deepEqual(fake.workerUrls, ['/vendor/maplibre-gl-worker.mjs']);
  fake.glMap.fire('style.load');
  assert.equal(fake.glMap.layoutCalls.length, 1);
  assert.deepEqual(fake.glMap.layoutCalls[0], [
    'place-label', 'text-field', ['coalesce', ['get', 'name:zh'], ['get', 'name:zh-Hans'], ['get', 'name:latin']],
  ]);
  fake.glMap.fire('load');
  assert.equal(controller.state, 'openfreemap');
  assert.deepEqual(styleStates.at(-1), { styleId: DEFAULT_STYLE, state: 'openfreemap' });
  assert.ok(map.attributions.has(basemapUrls.openFreeMapAttribution));
  assert.ok(map.hasLayer(overlay));
  assert.equal(leaflet.tiles.length, 0);
});

test('BasemapController reports the initial style when it finished before listeners were attached', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const fake = fakeMaplibreModules();
  fake.glMap.styleLoaded = true;
  const styleStates = [];
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onStyleState: state => styleStates.push(state),
    loadModules: async () => fake.modules,
    canUseWebGL2: () => true,
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());
  await controller.ready;

  assert.equal(controller.state, 'openfreemap');
  assert.deepEqual(styleStates.at(-1), { styleId: DEFAULT_STYLE, state: 'openfreemap' });
  assert.equal(fake.glMap.layoutCalls.length, 1);
  assert.ok(map.attributions.has(basemapUrls.openFreeMapAttribution));
});

test('BasemapController switches all styles, ignores stale loads, and preserves the map view and overlays', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap().setView([40.1, 116.4], 13);
  const overlay = new FakeGroup();
  const polygon = new FakeLayer(square);
  overlay.addLayer(polygon);
  overlay.addTo(map);
  const fake = fakeMaplibreModules();
  const styleStates = [];
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onStyleState: state => styleStates.push(state),
    loadModules: async () => fake.modules,
    canUseWebGL2: () => true,
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());
  await controller.ready;
  fake.glMap.fire('style.load', { style: fake.glMap.style });

  for (const id of STYLE_IDS.filter(value => value !== DEFAULT_STYLE)) {
    assert.equal(controller.setStyle(id), true);
    assert.equal(controller.styleId, id);
    assert.equal(controller.state, 'loading');
    assert.equal(fake.glMap.styleRequests.at(-1), basemapUrls.openFreeMapStyles[id]);
    assert.deepEqual(fake.glMap.styleOptions.at(-1), { diff: false });
    fake.glMap.fire('style.load', { style: fake.glMap.style });
    assert.equal(controller.state, 'openfreemap');
  }

  assert.equal(controller.setStyle('liberty'), true);
  const obsoleteStyle = fake.glMap.style;
  assert.equal(controller.setStyle('dark'), true);
  assert.equal(controller.state, 'loading');
  fake.glMap.fire('style.load', { style: obsoleteStyle });
  assert.equal(controller.state, 'loading');
  fake.glMap.fire('style.load', { style: fake.glMap.style });
  assert.equal(controller.state, 'openfreemap');
  assert.equal(controller.setStyle('osm'), false);

  assert.deepEqual(map.center, { lat: 40.1, lng: 116.4 });
  assert.equal(map.zoom, 13);
  assert.ok(map.hasLayer(overlay));
  assert.deepEqual(polygon.position, square);
  assert.equal(fake.layers.length, 1);
  assert.deepEqual(styleStates.at(-1), { styleId: 'dark', state: 'openfreemap' });
  assert.ok(map.attributions.has(basemapUrls.openFreeMapAttribution));
  assert.equal(leaflet.tiles.length, 0);
});

test('BasemapController uses the latest style selected before MapLibre finishes initializing', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const fake = fakeMaplibreModules();
  let resolveModules;
  const modulesReady = new Promise(resolve => { resolveModules = resolve; });
  const controller = new BasemapController(map, {
    L: leaflet.L,
    loadModules: () => modulesReady,
    canUseWebGL2: () => true,
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());

  assert.equal(controller.setStyle('liberty'), true);
  assert.equal(controller.setStyle('fiord'), true);
  resolveModules(fake.modules);
  await controller.ready;

  assert.equal(fake.layers.length, 1);
  assert.equal(fake.layers[0].options.style, basemapUrls.openFreeMapStyles.fiord);
  fake.glMap.fire('style.load', { style: fake.glMap.style });
  assert.equal(controller.state, 'openfreemap');
  assert.equal(controller.styleId, 'fiord');
});

test('BasemapController falls back to OSM when a requested style swap throws', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const fake = fakeMaplibreModules();
  const styleStates = [];
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onStyleState: state => styleStates.push(state),
    loadModules: async () => fake.modules,
    canUseWebGL2: () => true,
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());
  await controller.ready;
  fake.glMap.fire('style.load', { style: fake.glMap.style });
  fake.glMap.setStyle = () => { throw new Error('style swap failed'); };

  assert.equal(controller.setStyle('fiord'), true);
  assert.equal(controller.styleId, 'fiord');
  assert.equal(controller.state, 'osm');
  assert.equal(fake.layers[0].removed, true);
  assert.equal(leaflet.tile.options.url, basemapUrls.osmTiles);
  assert.deepEqual(styleStates.at(-1), { styleId: 'fiord', state: 'osm' });
});

test('BasemapController skips the GL adapter when WebGL2 probing fails', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const messages = [];
  let moduleLoads = 0;
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onMessage: message => messages.push(message),
    canUseWebGL2: () => false,
    loadModules: async () => { moduleLoads++; return fakeMaplibreModules().modules; },
  });
  t.after(() => controller.destroy());

  await controller.ready;
  assert.equal(controller.state, 'osm');
  assert.equal(moduleLoads, 0);
  assert.equal(leaflet.tile.options.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.match(leaflet.tile.options.attribution, /OpenStreetMap contributors/);
  assert.equal(messages.length, 1);
  leaflet.tile.fire('tileerror');
  leaflet.tile.fire('tileerror');
  assert.equal(messages.filter(message => message.includes('标准地图瓦片暂时无法加载')).length, 1);
});

test('BasemapController detaches a Leaflet layer whose MapLibre constructor throws', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  let unsafeCleanupCalls = 0;
  const brokenLayer = new FakeLayer(null);
  brokenLayer.addTo = target => { target.addLayer(brokenLayer); throw new Error('WebGL context creation failed'); };
  brokenLayer.getMaplibreMap = () => undefined;
  brokenLayer.onRemove = () => { unsafeCleanupCalls++; throw new Error("Cannot read properties of undefined (reading '_actualCanvas')"); };
  const controller = new BasemapController(map, {
    L: leaflet.L,
    canUseWebGL2: () => true,
    loadModules: async () => ({
      maplibre: { setWorkerUrl() {} },
      maplibreGL: () => brokenLayer,
    }),
  });
  t.after(() => controller.destroy());

  await controller.ready;
  assert.equal(controller.state, 'osm');
  assert.equal(unsafeCleanupCalls, 0);
  assert.equal(map.hasLayer(brokenLayer), false);
  assert.equal(map.hasLayer(leaflet.tile), true);
});

test('BasemapController falls back after repeated OpenFreeMap errors without removing overlays', async t => {
  const leaflet = makeFakeLeaflet();
  const map = new FakeMap();
  const overlay = new FakeGroup().addTo(map);
  const messages = [];
  const fake = fakeMaplibreModules();
  const controller = new BasemapController(map, {
    L: leaflet.L,
    onMessage: message => messages.push(message),
    loadModules: async () => fake.modules,
    canUseWebGL2: () => true,
    startupTimeoutMs: 60_000,
  });
  t.after(() => controller.destroy());
  await controller.ready;

  fake.glMap.fire('error', { error: new Error('HTTP 503') });
  fake.glMap.fire('error', { error: new Error('HTTP 503') });
  assert.equal(controller.state, 'loading');
  fake.glMap.fire('error', { error: new Error('HTTP 503') });
  assert.equal(controller.state, 'osm');
  assert.equal(fake.layers[0].removed, true);
  assert.equal(leaflet.tile.options.url, basemapUrls.osmTiles);
  assert.ok(map.hasLayer(overlay));
  assert.equal(messages.length, 1);

  assert.equal(controller.setStyle('bright'), true);
  assert.equal(controller.state, 'loading');
  assert.equal(fake.layers.length, 2);
  assert.equal(fake.layers[1].options.style, basemapUrls.openFreeMapStyles.bright);
  fake.glMap.fire('style.load', { style: fake.glMap.style });
  assert.equal(controller.state, 'openfreemap');
  assert.equal(map.hasLayer(leaflet.tile), false);
  assert.ok(map.hasLayer(overlay));
});
