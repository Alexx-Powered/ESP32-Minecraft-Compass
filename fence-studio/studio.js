import config from './config.js';
import { StudioMap } from './map.js';
import { makeFence, makeGeneralFence, makeTarget } from './geo.js';
import { legacyFence } from './legacy.js';
import { findPlaces } from './search.js';
import { createStylePicker } from './style-picker.js';

const $ = id => document.getElementById(id);
const names = { fence: '', target: '' };
let kind = 'fence', state = { mode: 'idle', points: [], target: null }, studio;
let exportText = '', pendingSearch = null, sheetOpen = false;
let sampleLayer, sampleVisible = false, userStarted = false;

function say(message, error = false) {
  $('message').textContent = message;
  $('message').classList.toggle('error', error);
}
function exportFeature(subject) {
  if (subject === 'target') return makeTarget(state.target, names.target);
  if ($('format').value === 'device') return makeFence(state.points, names.fence);
  const feature = makeGeneralFence(state.points, names.fence);
  return $('format').value === 'legacy' ? legacyFence(feature) : feature;
}
function render() {
  const fence = kind === 'fence', busy = state.mode !== 'idle';
  const pickingTarget = state.mode === 'placing-target';
  const has = fence ? state.points.length > 0 : !!state.target;
  const visibleSheet = sheetOpen && !busy && has;
  $('inspector').hidden = !visibleSheet;
  $('workspace').classList.toggle('sheet-open', visibleSheet);
  $('workspace').classList.toggle('picking-target', pickingTarget);
  $('dock').hidden = busy;
  $('fence-tab').querySelector('span').textContent = state.points.length ? '我的围栏' : '绘制围栏';
  $('target-tab').querySelector('span').textContent = state.target ? '我的目标点' : '放置目标点';
  $('fence-tab').disabled = busy && !fence;
  $('target-tab').disabled = busy && fence;
  $('tool-title').textContent = fence ? '围栏属性' : '目标点属性';
  $('name-label').textContent = fence ? '围栏名称' : '目标名称';
  $('feature-name').placeholder = fence ? '例如：学院路校区' : '例如：校园南门';
  $('format-row').hidden = !fence;
  $('rest').hidden = busy;
  $('active').hidden = !busy;
  $('finish').hidden = pickingTarget;
  $('undo').hidden = !['drawing','editing'].includes(state.mode);
  $('undo').disabled = !state.points.length;
  $('use-center').hidden = state.mode === 'editing' || pickingTarget;
  document.querySelector('.crosshair').hidden = !busy || pickingTarget;
  $('vertex-tools').hidden = state.mode !== 'editing';
  if (state.mode === 'editing') {
    const selector = $('vertex');
    const index = Math.min(Math.max(selector.selectedIndex, 0), state.points.length - 1);
    if (selector.options.length !== state.points.length) {
      selector.replaceChildren(...state.points.map((_, i) => new Option('顶点 '+(i+1), String(i))));
    }
    selector.selectedIndex = index;
    $('delete-vertex').disabled = state.points.length <= 3;
  }
  $('edit').hidden = !has;
  $('edit').querySelector('span').textContent = fence ? '编辑顶点' : '更改位置';
  $('fit').hidden = $('clear').hidden = !has;
  $('fit').textContent = fence ? '定位至围栏' : '定位至目标';
  $('clear').textContent = fence ? '清除围栏' : '清除目标';
  $('start').hidden = !fence;
  $('start').textContent = '重新绘制';
  $('mode-label').textContent = state.mode === 'editing' ? '调整边界' :
    pickingTarget ? (state.target ? '点地图选择新位置' : '点地图放置目标点') : '点地图添加顶点';
  $('hint').hidden = pickingTarget;
  $('hint').textContent = state.points.length+' 个顶点';
  if (pickingTarget) $('map').setAttribute('aria-describedby','mode-label');
  else $('map').removeAttribute('aria-describedby');
  $('geometry-summary').textContent = fence ? '已选 '+state.points.length+' 个顶点' :
    state.target ? state.target.map(v=>v.toFixed(7)).join(', ') : '尚无目标点';
  $('export-hint').textContent = !fence || $('format').value === 'device' ?
    '复制后连接指南针热点，在设备配置页粘贴。' :
    $('format').value === 'general' ? '保留完整边界，适用于支持标准 GeoJSON 的工具。' : '供高德地图回放。指南针仅接受 WGS84。';
  exportText = '';
  $('size').textContent = '';
  if (has && !busy) {
    try {
      const feature = exportFeature(kind);
      exportText = JSON.stringify(feature);
      const area = feature.properties.areaSquareMeters;
      if (fence && Number.isFinite(area)) $('geometry-summary').textContent += ' · '+Math.round(area).toLocaleString()+' m²';
      $('size').textContent = new TextEncoder().encode(exportText).length+' 字节';
    } catch (e) { $('size').textContent = e.message; }
  }
  $('copy').disabled = $('preview').disabled = !exportText;
}
function switchTo(next) {
  if (state.mode !== 'idle') return;
  kind = next;
  $('feature-name').value = names[kind];
  say(''); render();
}
function action(method, ...args) {
  if (!studio) return;
  say('');
  if (['draw','place','edit'].includes(method)) {
    userStarted = true;
    dismissSearch();
    showSample(false);
    $('rest').querySelector('details').open = false;
  }
  try {
    studio[method](...args);
    if (['draw','place','edit'].includes(method) && state.mode !== 'idle') {
      $('map').focus({preventScroll:true});
    }
  } catch (e) { say(e.message, true); }
}
const basemapOptions = createStylePicker(config.defaultStyle, id => studio?.basemap.setStyle(id));
try {
  studio = new StudioMap($('map'), next => {
    const finished = state.mode !== 'idle' && next.mode === 'idle';
    const finishedTarget = finished && state.mode === 'placing-target';
    if (finished) sheetOpen = true;
    state = next; render();
    if (finished && !$('inspector').hidden) fitObject(finishedTarget);
    if (finishedTarget) $(next.target ? 'edit' : 'target-tab').focus({preventScroll:true});
  }, say, {basemapOptions, onTargetSelect() { switchTo('target'); action('place'); }});
} catch { say('地图初始化失败，请刷新页面重试。', true); }
render();
if (location.hash === '#styles') $('style-panel').showPopover?.();
function openTool(subject) {
  switchTo(subject);
  if (subject === 'fence' ? state.points.length : state.target) {
    sheetOpen = true; render(); fitObject();
  } else action(subject === 'fence' ? 'draw' : 'place');
}
$('fence-tab').onclick = () => openTool('fence');
$('target-tab').onclick = () => openTool('target');
$('close-sheet').onclick = () => { sheetOpen = false; say(''); render(); $(kind+'-tab').focus(); };
$('help').onclick = () => $('help-dialog').showModal();
function showSample(show) {
  if (!sampleLayer || !studio) return;
  sampleVisible = show;
  if (show) sampleLayer.addTo(studio.map); else sampleLayer.remove();
  $('sample-toggle').setAttribute('aria-pressed', String(show));
}
// The shipped campus example is a reference overlay. It never becomes a user's
// draft or export, and disappears as soon as drawing or navigation begins.
async function loadSample() {
  if (!studio) return;
  const res = await fetch('./beihang-fence.geojson');
  if (!res.ok) return;
  const feature = await res.json();
  sampleLayer = window.L.geoJSON(feature, {interactive:false,style:{
    className:'sample-outline', color:'#406d58', weight:2.4, dashArray:'6 4', fillColor:'#7daa87',fillOpacity:.18
  }});
  const center = sampleLayer.getBounds().getCenter();
  window.L.tooltip({direction:'center',permanent:true,className:'sample-label'}).setLatLng(center)
    .setContent('北航学院路校区 · 示例围栏').addTo(sampleLayer);
  $('sample-toggle').hidden = false;
  if (!userStarted) {
    showSample(true);
    frameSample();
  }
}
function frameSample() {
  studio.map.fitBounds(sampleLayer.getBounds(), {paddingTopLeft:[32,74],paddingBottomRight:[32,112],maxZoom:16,animate:false});
}
$('sample-toggle').onclick = () => {
  showSample(!sampleVisible);
  if (sampleVisible) frameSample();
};
loadSample().catch(()=>{});
$('feature-name').oninput = e => { names[kind] = e.target.value; render(); };
$('format').onchange = () => { say(''); render(); };
$('start').onclick = () => action('draw');
$('edit').onclick = () => action(kind === 'target' ? 'place' : 'edit');
for (const method of ['cancel','finish','undo']) $(method).onclick = () => action(method);
function fitObject(keepZoom = false) {
  dismissSearch();
  const mapBox = $('map').getBoundingClientRect();
  const sheet = $('inspector').getBoundingClientRect();
  const search = $('search-form').getBoundingClientRect();
  const toggle = $('sample-toggle').getBoundingClientRect();
  // A phone sheet covers the bottom of the map, a desktop sheet covers its right.
  const atBottom = sheet.width > mapBox.width * 0.7;
  studio.fit(kind, {
    keepZoom,
    top: Math.max(0, search.bottom - mapBox.top, toggle.bottom - mapBox.top),
    right: atBottom ? 0 : mapBox.right - sheet.left,
    bottom: atBottom ? mapBox.bottom - sheet.top : 0,
  });
}
$('fit').onclick = () => fitObject();
$('use-center').onclick = () => action('addPointAtCenter');
$('delete-vertex').onclick = () => action('deleteVertex', $('vertex').selectedIndex);
$('replace-vertex').onclick = () => action('moveVertex', $('vertex').selectedIndex, studio.centerPoint());
$('clear').onclick = () => {
  $('clear-title').textContent = '清除当前'+(kind === 'fence' ? '围栏' : '目标点')+'？';
  $('clear-dialog').returnValue = '';
  $('clear-dialog').showModal();
};
$('clear-dialog').onclose = () => { if ($('clear-dialog').returnValue === 'clear') action('clear',kind); };
function preview() {
  $('json-text').value = exportText;
  $('json-dialog').showModal();
  $('json-text').select();
}
$('preview').onclick = preview;
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(exportText); say('GeoJSON 已复制。'); }
  catch { preview(); }
};
// Preserve browser editing shortcuts when focus is in a text field or dialog.
document.addEventListener('keydown', e => {
  if (e.target.closest('#style-panel') || $('style-panel').matches(':popover-open')) return;
  if (e.key === '/' && !e.target.closest('input,textarea,select,dialog') && !document.querySelector('dialog[open]')) {
    e.preventDefault(); $('query').focus(); return;
  }
  if (state.mode === 'idle' || e.target.closest('input,textarea,select,dialog') || e.defaultPrevented) return;
  if (e.key === 'Escape') { e.preventDefault(); action('cancel'); }
  if (e.key === 'Enter' && state.mode !== 'placing-target' && !e.target.closest('button,a,[role=button],summary')) { e.preventDefault(); action('finish'); }
  if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && state.mode === 'drawing') { e.preventDefault(); action('undo'); }
});
function dismissSearch() {
  pendingSearch?.abort(); pendingSearch = null;
  $('search-button').disabled = false; $('results').hidden = true; $('places').replaceChildren();
}
$('dismiss').onclick = dismissSearch;
$('query').oninput = dismissSearch;
$('search-form').onsubmit = async e => {
  e.preventDefault(); dismissSearch();
  const q = $('query').value.trim();
  if (!q) return;
  const job = new AbortController();
  pendingSearch = job;
  const timer = setTimeout(() => job.abort(), 9000);
  $('search-button').disabled = true; $('results').hidden = false;
  $('search-state').textContent = '正在查找…';
  try {
    const places = await findPlaces(q, config.search, job.signal);
    if (pendingSearch !== job) return;
    $('search-state').textContent = places.length ? '选择地点' : '未找到地点，可输入经度、纬度。';
    for (const place of places) {
      const button = document.createElement('button'), detail = document.createElement('small');
      button.type = 'button'; button.textContent = place.name;
      detail.textContent = place.detail; button.append(detail);
      button.onclick = () => {
        userStarted = true; showSample(false);
        action('locate', ...place.point); dismissSearch();
        say('已定位到'+place.name+'。');
      };
      $('places').append(button);
    }
  } catch (e) {
    if (pendingSearch === job) $('search-state').textContent = e instanceof TypeError || job.signal.aborted ?
      '搜索服务连接失败，可输入经纬度继续。' : e.message;
  } finally {
    clearTimeout(timer);
    if (pendingSearch === job) { pendingSearch = null; $('search-button').disabled = false; }
  }
};
// Statistics run independently of map setup. Send one empty POST per page load.
if (config.counter) {
  fetch(config.counter, { method:'POST', credentials:'omit', referrerPolicy:'strict-origin',
    signal:AbortSignal.timeout(5000) }).then(async response => {
    if (!response.ok) return;
    const {total} = await response.json();
    if (Number.isSafeInteger(total) && total >= 0) {
      $('views').textContent = '累计浏览 '+total.toLocaleString()+' 次'; $('views').hidden = false;
    }
  }).catch(() => {});
}
// Expose the same read-only result as the clipboard to supporting browsers.
if (document.modelContext?.registerTool) {
  for (const subject of ['fence','target']) {
    const key = subject === 'fence' ? 'hasFence' : 'hasTarget';
    const tool = { name:'get_'+subject+'_geojson', description:'Read the completed '+subject+' feature.',
      inputSchema:{type:'object',properties:{},additionalProperties:false},
      annotations:{readOnlyHint:true,untrustedContentHint:true},
      execute(input) {
        if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length)
          throw new Error('Expected an empty object.');
        if (state.mode !== 'idle' || !(subject === 'target' ? state.target : state.points.length)) return {[key]:false,mode:state.mode};
        return {[key]:true,geojson:exportFeature(subject)};
      }};
    try { Promise.resolve(document.modelContext.registerTool(tool)).catch(()=>{}); } catch { /* Optional browser API. */ }
  }
}
