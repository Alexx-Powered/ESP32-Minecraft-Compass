const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const OPENFREEMAP_ATTRIBUTION = '&copy; <a href="https://openfreemap.org/">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';

function detectWebGL2() {
  try {
    const canvas = globalThis.document?.createElement?.('canvas');
    const context = canvas?.getContext?.('webgl2');
    if (!context) return false;
    context.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}

function globalModules() {
  const root = globalThis.window;
  const maplibre = root?.maplibregl;
  const adapter = root?.MaplibreGLLeaflet;
  if (!maplibre || !adapter?.maplibreGL) {
    throw new Error('MapLibre browser scripts are unavailable.');
  }
  return {
    maplibre,
    maplibreGL: adapter.maplibreGL,
  };
}

/** Keeps the map's base layer independent from all user and reference overlays. */
export class BasemapController {
  constructor(map, {
    L = globalThis.window?.L,
    onMessage = () => {},
    loadModules = globalModules,
    canUseWebGL2 = detectWebGL2,
    workerUrl = new URL('./vendor/maplibre-gl-worker.mjs', import.meta.url).href,
    startupTimeoutMs = 12_000,
    errorWindowMs = 5_000,
    errorThreshold = 3,
  } = {}) {
    if (!map || !L) throw new Error('BasemapController requires a Leaflet map and window.L.');
    this.map = map;
    this.L = L;
    this.onMessage = typeof onMessage === 'function' ? onMessage : () => {};
    this.loadModules = loadModules;
    this.canUseWebGL2 = canUseWebGL2;
    this.workerUrl = workerUrl;
    this.startupTimeoutMs = startupTimeoutMs;
    this.errorWindowMs = errorWindowMs;
    this.errorThreshold = errorThreshold;
    this.state = 'loading';
    this.glLayer = null;
    this.glMap = null;
    this.osmLayer = null;
    this._destroyed = false;
    this._loaded = false;
    this._notified = new Set();
    this._glErrors = [];
    this._startupTimer = null;
    this._readyResolve = null;
    this.ready = new Promise(resolve => { this._readyResolve = resolve; });
    void this._start();
  }

  async _start() {
    try {
      if (!this.canUseWebGL2()) {
        this._useOsm('WebGL2 is unavailable in this browser.');
        this._resolveReady();
        return;
      }
      const modules = await this.loadModules();
      if (this._destroyed) return this._resolveReady();
      const { maplibre, maplibreGL } = modules;
      if (!maplibre || typeof maplibreGL !== 'function') {
        throw new Error('MapLibre browser scripts are unavailable.');
      }
      if (typeof maplibre.setWorkerUrl === 'function') {
        maplibre.setWorkerUrl(this.workerUrl);
      }

      this.glLayer = maplibreGL({
        style: OPENFREEMAP_STYLE,
        maxZoom: 19,
        attributionControl: false,
      });
      this.glLayer.addTo(this.map);
      this.glMap = this.glLayer.getMaplibreMap?.();
      if (!this.glMap?.on) throw new Error('MapLibre did not create a WebGL map.');
      this._onLoad = () => this._markLoaded();
      this._onStyleLoad = () => this._preferChineseLabels();
      this._onError = event => this._recordGlError(event);
      this.glMap.on('load', this._onLoad);
      this.glMap.on('style.load', this._onStyleLoad);
      this.glMap.on('error', this._onError);
      this._startupTimer = setTimeout(() => {
        if (!this._loaded) this._useOsm('OpenFreeMap did not finish loading.');
      }, this.startupTimeoutMs);
      this._resolveReady();
    } catch (error) {
      this._useOsm(error?.message || 'OpenFreeMap could not be initialized.');
      this._resolveReady();
    }
  }

  _markLoaded() {
    if (this._destroyed || this.state === 'osm') return;
    this._loaded = true;
    this.state = 'openfreemap';
    clearTimeout(this._startupTimer);
    this._startupTimer = null;
    this.map.attributionControl?.addAttribution?.(OPENFREEMAP_ATTRIBUTION);
  }

  _preferChineseLabels() {
    const styleLayers = this.glMap?.getStyle?.()?.layers || [];
    for (const layer of styleLayers) {
      if (layer.type !== 'symbol') continue;
      const field = layer.layout?.['text-field'];
      if (field === undefined) continue;
      const encoded = JSON.stringify(field);
      if (!/name(?::[a-z0-9-]+)?/i.test(encoded || '')) continue;
      try {
        this.glMap.setLayoutProperty(layer.id, 'text-field', [
          'coalesce', ['get', 'name:zh'], ['get', 'name:zh-Hans'], field,
        ]);
      } catch {
        // Keep the original Positron label if a layer rejects an override.
      }
    }
  }

  _recordGlError(event) {
    if (this._destroyed || this.state === 'osm') return;
    const error = event?.error || event;
    if (/webgl.*context|context.*lost/i.test(String(error?.message || error))) {
      this._useOsm('WebGL context was lost.');
      return;
    }
    const now = Date.now();
    this._glErrors = this._glErrors.filter(time => now - time <= this.errorWindowMs);
    this._glErrors.push(now);
    if (this._glErrors.length >= this.errorThreshold) {
      this._useOsm('OpenFreeMap returned repeated tile or style errors.');
    }
  }

  _removeGlLayer() {
    clearTimeout(this._startupTimer);
    this._startupTimer = null;
    if (this.glMap && this._onLoad) this.glMap.off?.('load', this._onLoad);
    if (this.glMap && this._onStyleLoad) this.glMap.off?.('style.load', this._onStyleLoad);
    if (this.glMap && this._onError) this.glMap.off?.('error', this._onError);
    this.map.attributionControl?.removeAttribution?.(OPENFREEMAP_ATTRIBUTION);
    if (this.glLayer) {
      let glMap;
      try { glMap = this.glMap || this.glLayer.getMaplibreMap?.(); } catch { /* Partially initialized adapter. */ }
      let removed = false;
      if (glMap) {
        try {
          this.glLayer.remove?.();
          removed = !this.map.hasLayer?.(this.glLayer);
        } catch {
          // A MapLibre constructor can fail after Leaflet has registered the layer.
        }
      }
      if (!removed) this._detachFailedGlLayer(this.glLayer);
    }
    this.glLayer = null;
    this.glMap = null;
  }

  _detachFailedGlLayer(layer) {
    const originalOnRemove = layer.onRemove;
    const container = layer._container;
    // The adapter's onRemove assumes its MapLibre map finished constructing.
    // Bypass it when GL setup failed, while letting Leaflet clear its layer/event bookkeeping.
    layer.onRemove = function () {};
    try {
      this.map.removeLayer?.(layer);
    } catch {
      const events = layer.getEvents?.();
      if (events) this.map.off?.(events, layer);
      const id = layer._leaflet_id ?? this.L.Util?.stamp?.(layer);
      if (id !== undefined) delete this.map._layers?.[id];
      if (layer._map === this.map) layer._map = null;
    } finally {
      layer.onRemove = originalOnRemove;
      if (container?.parentNode) {
        try { container.parentNode.removeChild(container); } catch { /* Already detached. */ }
      }
    }
  }

  _useOsm(reason) {
    if (this._destroyed || this.state === 'osm' || this.state === 'error') return;
    this._removeGlLayer();
    try {
      this.osmLayer = this.L.tileLayer(OSM_TILES, {
        attribution: OSM_ATTRIBUTION,
        maxZoom: 19,
        updateWhenIdle: true,
        keepBuffer: 2,
      });
      this._onOsmTileError = () => this._notifyOnce('osm-tile', '标准地图瓦片暂时无法加载；仍可继续绘制、编辑和放置坐标。');
      this.osmLayer.on('tileerror', this._onOsmTileError);
      this.osmLayer.addTo(this.map);
      this.state = 'osm';
      this._notifyOnce('openfreemap', '矢量底图暂不可用，已切换到标准地图；地图编辑仍可继续。');
    } catch (error) {
      this.state = 'error';
      this._notifyOnce('basemap', '地图底图初始化失败；仍可继续编辑和导出坐标。');
    }
  }

  _notifyOnce(key, message) {
    if (this._notified.has(key)) return;
    this._notified.add(key);
    this.onMessage(message);
  }

  _resolveReady() {
    this._readyResolve?.(this.state);
    this._readyResolve = null;
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    clearTimeout(this._startupTimer);
    this._startupTimer = null;
    this._removeGlLayer();
    if (this.osmLayer) {
      this.osmLayer.off?.('tileerror', this._onOsmTileError);
      try { this.osmLayer.remove?.(); } catch { /* The Leaflet map may already be removed. */ }
      try { this.map.removeLayer?.(this.osmLayer); } catch { /* It may already be detached. */ }
    }
    this.osmLayer = null;
    this._resolveReady();
  }
}

export const basemapUrls = Object.freeze({
  openFreeMapStyle: OPENFREEMAP_STYLE,
  openFreeMapAttribution: OPENFREEMAP_ATTRIBUTION,
  osmTiles: OSM_TILES,
  osmAttribution: OSM_ATTRIBUTION,
});
