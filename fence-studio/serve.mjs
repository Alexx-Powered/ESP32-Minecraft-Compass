import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('./dist/', import.meta.url);
const mime = {html:'text/html; charset=utf-8', js:'text/javascript; charset=utf-8',
  mjs:'text/javascript; charset=utf-8', css:'text/css; charset=utf-8', png:'image/png',
  geojson:'application/geo+json', json:'application/json', map:'application/json', txt:'text/plain', jpg:'image/jpeg'};

// Windows MIME registry entries sometimes serve .js as text/plain. ES modules
// require an explicit JavaScript MIME type, as on the production Pages host.
export async function serveAsset(pathname, res) {
  const name = pathname || 'index.html';
  if (!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(name) || name.includes('..')) {
    res.writeHead(404).end(); return;
  }
  try {
    const file = await readFile(new URL(name, root));
    res.writeHead(200,{'Content-Type':mime[name.split('.').at(-1)] || 'application/octet-stream'}).end(file);
  } catch { res.writeHead(404).end(); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.argv[2] || 8080);
  http.createServer((req,res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    void serveAsset(new URL(req.url,'http://localhost').pathname.slice(1),res);
  }).listen(port,'127.0.0.1',()=>console.log('Local preview: http://127.0.0.1:'+port+'/'));
}
