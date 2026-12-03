import { DEFAULT_STYLE, STYLE_IDS, STYLE_NAMES } from './styles.js';

const storageKey = 'minecraft-compass:fence-studio:basemap';

export function createStylePicker(configuredStyle, applyStyle) {
  const siteDefault = STYLE_IDS.includes(configuredStyle) ? configuredStyle : DEFAULT_STYLE;
  let preference;
  try { preference = localStorage.getItem(storageKey); } catch { /* Private storage may be unavailable. */ }
  if (!STYLE_IDS.includes(preference)) preference = null;
  let selected = preference ?? siteDefault;
  let renderState = 'loading';

  const list = document.getElementById('style-list');
  const status = document.getElementById('style-status');
  const reset = document.getElementById('style-reset');
  const inputs = new Map();

  function update() {
    for (const [id, input] of inputs) input.checked = id === selected;
    const raster = renderState === 'osm' || renderState === 'error';
    document.getElementById('workspace').dataset.basemap = raster ? 'osm' : selected;
    reset.disabled = preference === null;
    if (renderState === 'error') status.textContent = '底图暂不可用';
    else if (raster) status.textContent = '当前显示标准地图';
    else if (renderState === 'loading') status.textContent = '正在载入' + STYLE_NAMES[selected] + '…';
    else status.textContent = preference ? '我的选择 · ' + STYLE_NAMES[selected] : '站点默认 · ' + STYLE_NAMES[siteDefault];
  }

  function choose(value) {
    preference = value;
    try {
      if (value === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, value);
    } catch { /* The selection still applies to this tab. */ }
    selected = value ?? siteDefault;
    update();
    applyStyle(selected);
  }

  for (const id of STYLE_IDS) {
    const label = document.createElement('label');
    label.className = 'style-card';
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'basemap-style'; input.value = id;
    input.addEventListener('change', () => choose(id));
    const thumb = document.createElement('img');
    thumb.src = './style-previews/' + id + '.jpg'; thumb.alt = ''; thumb.loading = 'lazy';
    const name = document.createElement('strong');
    name.textContent = STYLE_NAMES[id];
    const english = document.createElement('small');
    english.textContent = id[0].toUpperCase() + id.slice(1);
    label.append(input, thumb, name, english);
    list.append(label);
    inputs.set(id, input);
  }
  reset.addEventListener('click', () => choose(null));
  update();
  return {
    styleId: selected,
    onStyleState({state, styleId}) {
      if (styleId !== selected) return;
      renderState = state;
      update();
    },
  };
}
