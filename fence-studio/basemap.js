import { DEFAULT_STYLE, STYLE_IDS } from './styles.js';

const STYLE_ID_SET = new Set(STYLE_IDS);
const openFreeMapStyleUrl = styleId => `https://tiles.openfreemap.org/styles/${styleId}`;
const OPENFREEMAP_STYLE = openFreeMapStyleUrl(DEFAULT_STYLE);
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
    onStyleState = () => {},
    styleId = DEFAULT_STYLE,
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
    this.onStyleState = typeof onStyleState === 'function' ? onStyleState : () => {};
    this.styleId = STYLE_ID_SET.has(styleId) ? styleId : DEFAULT_STYLE;
    this.loadModules = loadModules;
    this.canUseWebGL2 = canUseWebGL2;
    this.workerUrl = workerUrl;
    this.startupTimeoutMs = startupTimeoutMs;
    this.errorWindowMs = errorWindowMs;
    this.errorThreshold = errorThreshold;
    this.state = null;
    this.glLayer = null;
    this.glMap = null;
    this.osmLayer = null;
    this.modules = null;
    this._destroyed = false;
    this._starting = false;
    this._webglUnavailable = false;
    this._hasVectorCredit = false;
    this._styleRequestId = 0;
    this._reportedStyleId = null;
    this._notified = new Set();
    this._glErrors = [];
    this._startupTimer = null;
    this._readyResolve = null;
    this.ready = new Promise(resolve => { this._readyResolve = resolve; });
    this._setState('loading');
    void this._start();
  }

  async _start() {
    if (this._starting || this._destroyed) return;
    this._starting = true;
    try {
      if (!this.canUseWebGL2()) {
        this._webglUnavailable = true;
        this._useOsm('WebGL2 is unavailable in this browser.');
        return;
      }
      this._armStyleTimeout();
      const modules = this.modules || await this.loadModules();
      this.modules = modules;
      if (this._destroyed || this.state !== 'loading') return;
      const { maplibre, maplibreGL } = modules || {};
      if (!maplibre || typeof maplibreGL !== 'function') {
        throw new Error('MapLibre browser scripts are unavailable.');
      }
      if (typeof maplibre.setWorkerUrl === 'function') {
        maplibre.setWorkerUrl(this.workerUrl);
      }

      this.glLayer = maplibreGL({
        style: openFreeMapStyleUrl(this.styleId),
        maxZoom: 19,
        attributionControl: false,
      });
      this.glLayer.addTo(this.map);
      this.glMap = this.glLayer.getMaplibreMap?.();
      if (!this.glMap?.on) throw new Error('MapLibre did not create a WebGL map.');
      this._onStyleLoad = event => {
        if (this._isStaleStyleEvent(event)) return;
        this._preferChineseLabels();
        this._markLoaded();
      };
      this._onError = event => this._recordGlError(event);
      this.glMap.on('style.load', this._onStyleLoad);
      this.glMap.on('error', this._onError);
      if (this.glMap.isStyleLoaded?.()) {
        this._onStyleLoad({ style: this.glMap.style });
      }
    } catch (error) {
      this._useOsm(error?.message || 'OpenFreeMap could not be initialized.');
    } finally {
      this._starting = false;
      this._resolveReady();
    }
  }

  _armStyleTimeout() {
    clearTimeout(this._startupTimer);
    const requestId = this._styleRequestId;
    this._startupTimer = setTimeout(() => {
      if (!this._destroyed && this.state === 'loading' && requestId === this._styleRequestId) {
        this._useOsm('OpenFreeMap did not finish loading.');
      }
    }, this.startupTimeoutMs);
  }

  _isStaleStyleEvent(event) {
    return Boolean(event?.style && this.glMap?.style && event.style !== this.glMap.style);
  }

  _markLoaded() {
    if (this._destroyed || this.state === 'osm' || this.state === 'error') return;
    clearTimeout(this._startupTimer);
    this._startupTimer = null;
    // Leaflet reference-counts credits. All vector styles share one base layer.
    if (!this._hasVectorCredit) {
      this.map.attributionControl?.addAttribution?.(OPENFREEMAP_ATTRIBUTION);
      this._hasVectorCredit = true;
    }
    this._removeOsmLayer();
    this._setState('openfreemap');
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
        // Keep the style's original label if a layer rejects an override.
      }
    }
  }

  _recordGlError(event) {
    if (this._destroyed || this.state === 'osm') return;
    if (this._isStaleStyleEvent(event)) return;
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
    if (this.glMap && this._onStyleLoad) this.glMap.off?.('style.load', this._onStyleLoad);
    if (this.glMap && this._onError) this.glMap.off?.('error', this._onError);
    if (this._hasVectorCredit) {
      this.map.attributionControl?.removeAttribution?.(OPENFREEMAP_ATTRIBUTION);
      this._hasVectorCredit = false;
    }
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

  _removeOsmLayer() {
    if (!this.osmLayer) return;
    this.osmLayer.off?.('tileerror', this._onOsmTileError);
    try { this.osmLayer.remove?.(); } catch { /* The Leaflet map may already be removed. */ }
    try { this.map.removeLayer?.(this.osmLayer); } catch { /* It may already be detached. */ }
    this.osmLayer = null;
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
      if (!this.osmLayer) {
        const layer = this.L.tileLayer(OSM_TILES, {
          attribution: OSM_ATTRIBUTION,
          maxZoom: 19,
          updateWhenIdle: true,
          keepBuffer: 2,
        });
        this._onOsmTileError = () => this._notifyOnce('osm-tile', '标准地图瓦片暂时无法加载；仍可继续绘制、编辑和放置坐标。');
        layer.on('tileerror', this._onOsmTileError);
        layer.addTo(this.map);
        this.osmLayer = layer;
      }
      this._setState('osm');
      this._notifyOnce('openfreemap', '矢量底图暂不可用，已切换到标准地图；地图编辑仍可继续。');
    } catch (error) {
      this._setState('error');
      this._notifyOnce('basemap', '地图底图初始化失败；仍可继续编辑和导出坐标。');
    } finally {
      this._resolveReady();
    }
  }

  _setState(state) {
    const changed = this.state !== state || this._reportedStyleId !== this.styleId;
    this.state = state;
    if (!changed) return;
    this._reportedStyleId = this.styleId;
    try { this.onStyleState({ styleId: this.styleId, state }); } catch { /* Observers must not break map rendering. */ }
  }

  setStyle(id) {
    if (this._destroyed || !STYLE_ID_SET.has(id)) return false;
    if (id === this.styleId && this.state !== 'osm' && this.state !== 'error') return true;

    this.styleId = id;
    this._styleRequestId++;
    this._glErrors = [];
    if (!this.glMap) {
      if (this._webglUnavailable) {
        this._setState(this.state || 'osm');
        return true;
      }
      this._setState('loading');
      this._armStyleTimeout();
      void this._start();
      return true;
    }

    this._setState('loading');
    this._armStyleTimeout();
    try {
      if (typeof this.glMap.setStyle !== 'function') throw new Error('MapLibre cannot change styles.');
      // Full replacement gives each request its own style object, so late events from
      // superseded styles can be identified without changing the Leaflet map or overlays.
      this.glMap.setStyle(openFreeMapStyleUrl(id), { diff: false });
    } catch (error) {
      this._useOsm(error?.message || 'OpenFreeMap style could not be changed.');
    }
    return true;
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
    this._removeOsmLayer();
    this._resolveReady();
  }
}

export const basemapUrls = Object.freeze({
  openFreeMapStyle: OPENFREEMAP_STYLE,
  openFreeMapStyles: Object.freeze(Object.fromEntries(STYLE_IDS.map(id => [id, openFreeMapStyleUrl(id)]))),
  openFreeMapAttribution: OPENFREEMAP_ATTRIBUTION,
  osmTiles: OSM_TILES,
  osmAttribution: OSM_ATTRIBUTION,
});
