import { makeGeneralFence, makeTarget } from './geo.js';
import { BasemapController } from './basemap.js';

const MAX_VERTICES = 1000;

const clonePoint = point => point == null ? null : [point[0], point[1]];
const clonePoints = points => points.map(point => [point[0], point[1]]);
const toLatLng = point => [point[1], point[0]];

function readMapPoint(point) {
  if (!Array.isArray(point) || point.length !== 2 ||
      !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
    throw new Error('坐标必须是有限的 WGS84 [经度, 纬度]。');
  }
  return makeTarget(point).geometry.coordinates;
}

/** Leaflet 1.9 controller for one editable WGS84 polygon and one target point. */
export class StudioMap {
  constructor(el, onChange = () => {}, onMessage = () => {}, { basemapOptions = {}, onTargetSelect } = {}) {
    const L = globalThis.window?.L;
    if (!L) throw new Error('Leaflet 1.9 must be loaded as window.L before creating StudioMap.');
    if (typeof el === 'string') el = globalThis.document?.querySelector(el);
    if (!el) throw new Error('StudioMap needs a map container element.');

    this.L = L;
    this.el = el;
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
    this.onMessage = typeof onMessage === 'function' ? onMessage : () => {};
    this.onTargetSelect = onTargetSelect;
    this.tool = null;
    this.fenceMode = 'idle';
    this.points = [];
    this.target = null;
    this.draftPoints = [];
    this.originalPoints = null;
    this.undoStack = [];
    this._doubleClickWasEnabled = false;

    this.map = L.map(el, { zoomControl: true, attributionControl: true, preferCanvas: false });
    this.map.setView([39.9802, 116.3414], 16);
    this.basemap = new BasemapController(this.map, {
      L,
      onMessage: message => this._message(message),
      ...basemapOptions,
    });
    if (L.control?.scale) L.control.scale({ imperial: false }).addTo(this.map);

    this.committedLayer = L.layerGroup().addTo(this.map);
    this.draftLayer = L.layerGroup().addTo(this.map);
    this.editLayer = L.layerGroup().addTo(this.map);
    this.targetLayer = L.layerGroup().addTo(this.map);

    this._mapClick = event => this._handleMapClick(event);
    this._mapDoubleClick = event => this._handleMapDoubleClick(event);
    this._keyDown = event => this._handleKeyDown(event);
    this.map.on('click', this._mapClick);
    this.map.on('dblclick', this._mapDoubleClick);
    this.el.addEventListener?.('keydown', this._keyDown);
    this._renderAll();
    this._emit();
  }

  // Switching tools pauses the fence transaction; only finish/cancel resolves it.
  get mode() {
    return this.tool === 'fence' ? this.fenceMode : 'idle';
  }

  selectTool(tool) {
    if (tool !== 'fence' && tool !== 'target') return false;
    this.tool = tool;
    if (tool === 'fence' && this.fenceMode === 'idle' && !this.points.length) return this.draw();
    this._setDoubleClickZoom(this.mode !== 'drawing');
    this._renderAll();
    this._emit();
    return true;
  }

  draw() {
    this._discardFenceEdit();
    this.tool = 'fence';
    this.originalPoints = clonePoints(this.points);
    this.draftPoints = [];
    this.undoStack = [];
    this.fenceMode = 'drawing';
    this._setDoubleClickZoom(false);
    this._renderDraft();
    this._renderTarget();
    this._emit();
    this._message('绘制中：依次点击边界顶点，按 Enter 或点击“完成”闭合。');
    return true;
  }

  edit() {
    this._discardFenceEdit();
    if (this.points.length < 3) {
      this._message('当前没有可编辑的围栏，请先绘制围栏。');
      return false;
    }
    this.tool = 'fence';
    this.originalPoints = clonePoints(this.points);
    this.undoStack = [];
    this.fenceMode = 'editing';
    this._renderAll();
    this._emit();
    this._message('编辑中：拖动实心顶点调整边界，拖动边中间的“+”可插入顶点。');
    return true;
  }

  place() {
    return this.selectTool('target');
  }

  finish() {
    if (this.mode !== 'drawing' && this.mode !== 'editing') return false;
    const candidate = this.mode === 'drawing' ? this.draftPoints : this.points;
    let feature;
    try {
      feature = makeGeneralFence(candidate, '围栏');
    } catch (error) {
      this._message(error.message);
      return false;
    }

    this.points = feature.geometry.coordinates[0].slice(0, -1).map(point => [...point]);
    this.draftPoints = [];
    this.fenceMode = 'idle';
    this.originalPoints = null;
    this.undoStack = [];
    this._setDoubleClickZoom(true);
    this._renderAll();
    this._emit();
    this._message('围栏已完成。');
    return true;
  }

  undo() {
    if (this.mode === 'drawing') {
      if (!this.draftPoints.length) return false;
      this.draftPoints.pop();
      this._renderDraft();
      this._emit();
      return true;
    }
    if (this.mode === 'editing' && this.undoStack.length) {
      this.points = this.undoStack.pop();
      this._renderAll();
      this._emit();
      return true;
    }
    this._message('没有可撤销的地图更改。');
    return false;
  }

  cancel() {
    if (this.mode === 'idle') return false;
    this._discardFenceEdit();
    this._renderAll();
    this._emit();
    this._message('已取消本次围栏编辑。');
    return true;
  }

  clear(kind = 'all') {
    const selected = String(kind).toLowerCase();
    const clearsFence = ['all', 'fence', 'polygon', 'points'].includes(selected);
    const clearsTarget = ['all', 'target', 'point'].includes(selected);
    if (!clearsFence && !clearsTarget) {
      this._message('clear(kind) 支持 fence、target 或 all。');
      return false;
    }
    if (clearsFence) {
      this._discardFenceEdit();
      this.points = [];
    }
    if (clearsTarget) this.target = null;
    this._renderAll();
    this._emit();
    return true;
  }

  fit(kind = 'all', { top = 0, right = 0, bottom = 0, keepZoom = false } = {}) {
    const selected = String(kind).toLowerCase();
    const includeFence = ['all', 'fence', 'polygon', 'points'].includes(selected);
    const includeTarget = ['all', 'target', 'point'].includes(selected);
    if (!includeFence && !includeTarget) {
      this._message('fit(kind) 支持 fence、target 或 all。');
      return false;
    }

    const fitPoints = [];
    if (includeFence) {
      const active = this.mode === 'drawing' && this.draftPoints.length
        ? this.draftPoints : this.points;
      fitPoints.push(...active.map(toLatLng));
    }
    if (includeTarget && this.target) fitPoints.push(toLatLng(this.target));
    if (!fitPoints.length) {
      this._message('没有可缩放到的围栏或目标点。');
      return false;
    }
    if (selected === 'target' && keepZoom) {
      // Keep the tapped location still unless the new properties sheet covers it.
      const pixel = this.map.latLngToContainerPoint(fitPoints[0]);
      const size = this.map.getSize();
      const x = Math.max(20, Math.min(pixel.x, size.x - right - 20));
      const y = Math.max(top + 44, Math.min(pixel.y, size.y - bottom - 18));
      if (pixel.x !== x || pixel.y !== y) this.map.panBy([pixel.x - x, pixel.y - y], { animate: false });
    } else if (fitPoints.length === 1 && !top && !right && !bottom) this.map.setView(fitPoints[0], 16);
    else this.map.fitBounds(this.L.latLngBounds(fitPoints), {
      paddingTopLeft: [28, 28 + top], paddingBottomRight: [28 + right, 28 + bottom],
      maxZoom: fitPoints.length === 1 ? 16 : 17, animate: false,
    });
    return true;
  }

  locate(lng, lat, zoom = 16) {
    try {
      readMapPoint([lng, lat]);
    } catch (error) {
      this._message(error.message);
      return false;
    }
    if (!Number.isFinite(zoom) || zoom < 0 || zoom > 22) {
      this._message('地图缩放级别必须在 0～22 之间。');
      return false;
    }
    this.map.setView([lat, lng], zoom);
    return true;
  }

  centerPoint() {
    const center = this.map.getCenter();
    return [center.lng, center.lat];
  }

  addPointAtCenter() {
    const point = this.centerPoint();
    if (this.tool === 'target') return this._placeTarget(point);
    if (this.mode === 'editing') {
      this._message('编辑模式请调用 moveVertex(index, point) 或拖动中点插入。');
      return false;
    }
    if (this.mode !== 'drawing') this.draw();
    return this._appendDrawPoint(point);
  }

  /** Load or replace source geometry while keeping an unspecified geometry intact. */
  setGeometry(value) {
    try {
      let nextPoints = this.originalPoints ?? this.points;
      let nextTarget = this.target;
      let replacesFence = false;
      if (value?.type === 'Feature') {
        if (Object.hasOwn(value, 'crs')) throw new Error('GeoJSON 必须使用 WGS84，不能包含旧 crs 字段。');
        if (value.properties?.coordinateSystem !== undefined && value.properties.coordinateSystem !== 'WGS84') {
          throw new Error('只接受已经转换为 WGS84 的坐标。');
        }
        if (value.geometry?.type === 'Polygon') {
          if (!Array.isArray(value.geometry.coordinates) || value.geometry.coordinates.length !== 1) {
            throw new Error('只支持一个外环，不支持带内洞的多边形。');
          }
          const ring = value.geometry.coordinates[0];
          if (!Array.isArray(ring) || ring.length < 4 ||
              ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) {
            throw new Error('GeoJSON Polygon 必须使用闭合的外环。');
          }
          nextPoints = ring.slice(0, -1);
          replacesFence = true;
        } else if (value.geometry?.type === 'Point') {
          nextTarget = value.geometry.coordinates;
        } else {
          throw new Error('只支持 Polygon 围栏或 Point 目标 Feature。');
        }
      } else if (value && typeof value === 'object') {
        if (Object.hasOwn(value, 'points')) {
          nextPoints = value.points;
          replacesFence = true;
        }
        if (Object.hasOwn(value, 'target')) nextTarget = value.target;
      } else {
        throw new Error('几何数据须为 { points, target } 或 GeoJSON Feature。');
      }

      let normalizedPoints = [];
      if (nextPoints != null) {
        if (!Array.isArray(nextPoints)) throw new Error('围栏顶点必须是数组。');
        if (nextPoints.length) normalizedPoints = makeGeneralFence(nextPoints, '围栏').geometry.coordinates[0].slice(0, -1);
      }
      const normalizedTarget = nextTarget == null ? null : readMapPoint(nextTarget);

      if (replacesFence) {
        this._discardFenceEdit();
        this.points = normalizedPoints;
      }
      this.target = clonePoint(normalizedTarget);
      this._renderAll();
      this._emit();
      return true;
    } catch (error) {
      this._message(error.message);
      return false;
    }
  }

  setPolygon(points) {
    return this.setGeometry({ points });
  }

  setTarget(point) {
    return this.setGeometry({ target: point });
  }

  deleteVertex(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.points.length) {
      this._message('顶点编号无效。');
      return false;
    }
    if (this.mode !== 'editing') {
      this._message('请先进入围栏编辑模式。');
      return false;
    }
    if (this.points.length <= 3) {
      this._message('围栏至少保留 3 个顶点。');
      return false;
    }
    const next = clonePoints(this.points);
    next.splice(index, 1);
    return this._commitEdit(next);
  }

  moveVertex(index, point) {
    if (!Number.isInteger(index) || index < 0 || index >= this.points.length) {
      this._message('顶点编号无效。');
      return false;
    }
    if (this.mode !== 'editing') {
      this._message('请先进入围栏编辑模式。');
      return false;
    }
    try {
      const next = clonePoints(this.points);
      next[index] = readMapPoint(point);
      return this._commitEdit(next);
    } catch (error) {
      this._message(error.message);
      return false;
    }
  }

  destroy() {
    this.el.removeEventListener?.('keydown', this._keyDown);
    this.map.off('click', this._mapClick);
    this.map.off('dblclick', this._mapDoubleClick);
    this.basemap.destroy();
    this.map.remove();
  }

  _discardFenceEdit() {
    if (this.originalPoints) this.points = this.originalPoints;
    this.fenceMode = 'idle';
    this.draftPoints = [];
    this.originalPoints = null;
    this.undoStack = [];
    this._setDoubleClickZoom(true);
  }

  _setDoubleClickZoom(enabled) {
    const control = this.map.doubleClickZoom;
    if (!control) return;
    if (!enabled && control.enabled()) {
      this._doubleClickWasEnabled = true;
      control.disable();
    } else if (enabled && this._doubleClickWasEnabled) {
      control.enable();
      this._doubleClickWasEnabled = false;
    }
  }

  _handleMapClick(event) {
    if (!event?.latlng || !Number.isFinite(event.latlng.lng) || !Number.isFinite(event.latlng.lat)) return;
    const point = [event.latlng.lng, event.latlng.lat];
    if (this.tool === 'fence' && this.fenceMode === 'idle' && !this.points.length) this.draw();
    if (this.mode === 'drawing') {
      if (this.draftPoints.length >= 3 && this._nearFirstVertex(event)) {
        this.finish();
        return;
      }
      this._appendDrawPoint(point);
    } else if (this.tool === 'target') {
      // A tap can interrupt a fling. Freeze that view before converting the
      // actual screen pixel to WGS84 so the pin stays under the finger.
      this.map.stop?.();
      const location = event.containerPoint ? this.map.containerPointToLatLng(event.containerPoint) : event.latlng;
      const tap = location.wrap ? location.wrap() : location;
      this._placeTarget([tap.lng, tap.lat]);
    }
  }

  _nearFirstVertex(event) {
    if (!this.draftPoints.length || !event.containerPoint || !this.map.latLngToContainerPoint) return false;
    const first = this.map.latLngToContainerPoint(toLatLng(this.draftPoints[0]));
    const dx = first.x - event.containerPoint.x;
    const dy = first.y - event.containerPoint.y;
    return dx * dx + dy * dy <= 12 * 12;
  }

  _handleMapDoubleClick(event) {
    if (this.mode !== 'drawing') return;
    event?.originalEvent?.preventDefault?.();
    this.finish();
  }

  _handleKeyDown(event) {
    const tag = event.target?.tagName?.toLowerCase();
    if (['input', 'textarea', 'select'].includes(tag)) return;
    if (event.key === 'Escape' && this.mode !== 'idle') {
      event.preventDefault();
      this.cancel();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      if (this.mode === 'drawing' || this.mode === 'editing') {
        event.preventDefault();
        this.undo();
      }
    } else if (event.key === 'Enter' && (this.mode === 'drawing' || this.mode === 'editing') && event.target === this.el) {
      event.preventDefault();
      this.finish();
    }
  }

  _appendDrawPoint(point) {
    let snapped;
    try {
      snapped = readMapPoint(point);
    } catch (error) {
      this._message(error.message);
      return false;
    }
    if (this.draftPoints.length >= MAX_VERTICES) {
      this._message(`通用围栏最多支持 ${MAX_VERTICES} 个顶点。`);
      return false;
    }
    const previous = this.draftPoints.at(-1);
    if (previous && previous[0] === snapped[0] && previous[1] === snapped[1]) return false;
    this.draftPoints.push(snapped);
    this._renderDraft();
    this._emit();
    return true;
  }

  _placeTarget(point) {
    try {
      const replacing = this.target !== null;
      this.target = readMapPoint(point);
      this._renderTarget();
      this._emit();
      this._message(replacing ? '目标点已移动。' : '目标点已放置，再点地图可移动。');
      return true;
    } catch (error) {
      this._message(error.message);
      return false;
    }
  }

  _commitEdit(nextPoints) {
    if (nextPoints.length > MAX_VERTICES) {
      this._message(`通用围栏最多支持 ${MAX_VERTICES} 个顶点。`);
      return false;
    }
    this.undoStack.push(clonePoints(this.points));
    this.points = clonePoints(nextPoints);
    this._renderAll();
    this._emit();
    return true;
  }

  _insertVertex(index, point) {
    if (this.mode !== 'editing' || this.points.length >= MAX_VERTICES) {
      this._message(`编辑围栏最多支持 ${MAX_VERTICES} 个顶点。`);
      return false;
    }
    const next = clonePoints(this.points);
    next.splice(index, 0, [...point]);
    return this._commitEdit(next);
  }

  _renderAll() {
    if (this.fenceMode === 'drawing') {
      this._renderDraft();
      this.editLayer.clearLayers();
      this._renderTarget();
      return;
    }
    this._renderCommitted();
    this.draftLayer.clearLayers();
    if (this.mode === 'editing') this._renderEditHandles();
    else this.editLayer.clearLayers();
    this._renderTarget();
  }

  _drawLineOrPolygon(layer, points, style) {
    if (points.length >= 3) this.L.polygon(points.map(toLatLng), style).addTo(layer);
    else if (points.length >= 2) this.L.polyline(points.map(toLatLng), style).addTo(layer);
    points.forEach(point => {
      this.L.circleMarker(toLatLng(point), {
        className: 'fence-outline',
        radius: 4,
        color: style.color,
        weight: 2,
        fillColor: '#ffffff',
        fillOpacity: 1,
        interactive: false,
      }).addTo(layer);
    });
  }

  _renderCommitted() {
    this.committedLayer.clearLayers();
    this._drawLineOrPolygon(this.committedLayer, this.points, {
      className: 'fence-outline', color: '#ac492d', weight: 3, fillColor: '#f38b52', fillOpacity: 0.23,
    });
  }

  _renderDraft() {
    this.draftLayer.clearLayers();
    this._drawLineOrPolygon(this.draftLayer, this.draftPoints, {
      className: 'fence-outline', color: '#ad4d2b', weight: 3, dashArray: '7 5', fillColor: '#f38b52', fillOpacity: 0.16,
    });
  }

  _renderEditHandles() {
    this.editLayer.clearLayers();
    const count = this.points.length;
    this.points.forEach((point, index) => {
      const vertex = this.L.marker(toLatLng(point), {
        draggable: true,
        keyboard: true,
        title: `顶点 ${index + 1}：拖动调整位置`,
        icon: this.L.divIcon({
          className: 'studio-map-vertex',
          html: `<span aria-hidden="true">${index + 1}</span>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      }).addTo(this.editLayer);
      vertex.on('dragstart', () => this.undoStack.push(clonePoints(this.points)));
      vertex.on('dragend', event => {
        const location = event.target.getLatLng();
        try {
          const next = clonePoints(this.points);
          next[index] = readMapPoint([location.lng, location.lat]);
          this.points = next;
          this._renderAll();
          this._emit();
        } catch (error) {
          this.undoStack.pop();
          this._message(error.message);
          this._renderAll();
        }
      });

      const next = this.points[(index + 1) % count];
      const midpoint = [(point[0] + next[0]) / 2, (point[1] + next[1]) / 2];
      const add = this.L.marker(toLatLng(midpoint), {
        draggable: true,
        keyboard: true,
        title: `在顶点 ${index + 1} 和 ${(index + 1) % count + 1} 之间添加顶点`,
        icon: this.L.divIcon({
          className: 'studio-map-midpoint',
          html: '<span aria-hidden="true">+</span>',
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
      }).addTo(this.editLayer);
      let suppressClickUntil = 0;
      add.on('click', () => {
        if (Date.now() < suppressClickUntil) return;
        this._insertVertex(index + 1, readMapPoint(midpoint));
      });
      add.on('dragend', event => {
        const location = event.target.getLatLng();
        suppressClickUntil = Date.now() + 500;
        try {
          this._insertVertex(index + 1, readMapPoint([location.lng, location.lat]));
        } catch (error) {
          this._message(error.message);
        }
      });
    });
  }

  _renderTarget() {
    this.targetLayer.clearLayers();
    if (!this.target) return;
    const marker = this.L.marker(toLatLng(this.target), {
      keyboard: this.tool === 'target',
      interactive: this.tool === 'target',
      title: '查看目标点',
      alt: '查看目标点',
    }).addTo(this.targetLayer);
    marker.on('click', () => {
      if (this.tool === 'target') this.onTargetSelect?.();
    });
  }

  _emit() {
    const visiblePoints = this.mode === 'drawing' ? this.draftPoints :
      this.tool === 'target' && this.originalPoints ? this.originalPoints : this.points;
    this.onChange({
      tool: this.tool,
      mode: this.mode,
      points: clonePoints(visiblePoints),
      target: clonePoint(this.target),
    });
  }

  _message(message) {
    this.onMessage(message);
  }
}
