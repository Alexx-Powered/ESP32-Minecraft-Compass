import { cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { DEFAULT_STYLE, STYLE_IDS } from './styles.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = path.join(root, 'dist');
const vendor = path.join(out, 'vendor');
await mkdir(vendor, { recursive: true });
// Only browser assets enter GitHub Pages. Worker bindings and deployment files stay out.
for (const name of ['index.html', 'studio.css']) {
  await copyFile(path.join(root, name), path.join(out, name));
}
await cp(path.join(root, 'style-previews'), path.join(out, 'style-previews'), { recursive: true });
const leaflet = path.join(root, 'node_modules', 'leaflet');
for (const name of ['leaflet.js', 'leaflet.css', 'leaflet.js.map', 'images']) {
  await cp(path.join(leaflet, 'dist', name), path.join(vendor, name), { recursive: true });
}
await copyFile(path.join(leaflet, 'LICENSE'), path.join(vendor, 'Leaflet-LICENSE.txt'));
const maplibre = path.join(root, 'node_modules', 'maplibre-gl');
const maplibreAdapter = path.join(root, 'node_modules', '@maplibre', 'maplibre-gl-leaflet');
await build({
  entryPoints: [path.join(maplibre, 'dist', 'maplibre-gl.mjs')],
  bundle: true,
  format: 'iife',
  globalName: 'maplibregl',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  outfile: path.join(vendor, 'maplibre-gl.js'),
});
await copyFile(
  path.join(maplibreAdapter, 'dist', 'leaflet-maplibre-gl.js'),
  path.join(vendor, 'leaflet-maplibre-gl.js'),
);
await copyFile(path.join(maplibre, 'dist', 'maplibre-gl.css'), path.join(vendor, 'maplibre-gl.css'));
await copyFile(path.join(maplibre, 'dist', 'maplibre-gl-worker.mjs'), path.join(vendor, 'maplibre-gl-worker.mjs'));
await copyFile(path.join(maplibre, 'LICENSE.txt'), path.join(vendor, 'MapLibre-GL-LICENSE.txt'));
await copyFile(path.join(maplibreAdapter, 'LICENSE'), path.join(vendor, 'MapLibre-GL-Leaflet-LICENSE.txt'));
const config = {
  counter: process.env.FENCE_COUNTER_URL || '',
  search: process.env.FENCE_SEARCH_URL ?? 'https://photon.komoot.io/api/',
  defaultStyle: process.env.FENCE_DEFAULT_STYLE || DEFAULT_STYLE,
};
if (!STYLE_IDS.includes(config.defaultStyle)) throw new Error('Unknown FENCE_DEFAULT_STYLE: ' + config.defaultStyle);
for (const endpoint of [config.search, config.counter].filter(Boolean)) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Public service endpoints must be HTTPS URLs without credentials, query or fragment.');
}
await build({
  entryPoints: [path.join(root, 'studio.js')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: path.join(out, 'studio.js'),
  external: ['./config.js'],
});
await copyFile(
  path.join(root, '..', 'docs', 'examples', 'beihang-fence.geojson'),
  path.join(out, 'beihang-fence.geojson'),
);
await writeFile(path.join(out, 'config.js'), 'export default ' + JSON.stringify(config) + ';\n');
await writeFile(path.join(out, '.nojekyll'), '');
console.log('GitHub Pages artifact: fence-studio/dist');
