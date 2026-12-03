// Exercise the built Pages artifact at a project subpath, then submit its real
// output via the firmware's configuration UI to an in-browser mock ESP endpoint.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import counter from '../counter/src/index.js';
import {serveAsset} from '../serve.mjs';

const db=new DatabaseSync(':memory:');
db.exec(await readFile(new URL('../counter/migrations/0001_init.sql',import.meta.url),'utf8'));
let views=0, rejects=false;
const server=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if (pathname === '/api/view') {
    views++;
    const origin='http://127.0.0.1:'+server.address().port;
    const request=new Request(origin+pathname,{method:req.method,headers:req.headers});
    const response=await counter.fetch(request,{
      ALLOWED_ORIGINS:origin,
      DB:rejects?null:{prepare(sql){return {first:()=>db.prepare(sql).get()};}}
    });
    res.writeHead(response.status,Object.fromEntries(response.headers)).end(await response.text());
    return;
  }
  if (!pathname.startsWith('/compass/')) { res.writeHead(404).end(); return; }
  await serveAsset(pathname.slice('/compass/'.length),res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try {
  // Exercise the fallback in CI without relying on public tile or GPU services.
  browser=await chromium.launch({executablePath:process.env.COMPASS_BROWSER,headless:true,args:['--disable-webgl']});
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(6500);
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/config.js',r=>r.fulfill({contentType:'text/javascript',body:
    'export default {search:"",counter:"'+base+'/api/view",defaultStyle:"bright"};'}));
  // Geometry gestures do not require tiles. Avoid fetching public basemaps on each test run.
  await page.route('https://tile.openstreetmap.org/**',r=>r.fulfill({contentType:'image/png',
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+dPykAAAAASUVORK5CYII=','base64')}));
  await page.goto(base+'/compass/');
  await page.getByText('累计浏览 1 次').waitFor();
  await page.locator('#sample-toggle').waitFor();
  assert.equal(await page.locator('#sample-toggle').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#inspector').isVisible(),false);
  await page.locator('#help').click(); await page.locator('#help-dialog button').click();
  await page.locator('#query').fill('北航'); await page.locator('#search-button').click();
  await page.locator('#places button').click();
  assert.equal(await page.locator('#sample-toggle').getAttribute('aria-pressed'),'false');
  const map=page.locator('#map');
  const expectTool = async tool => {
    assert.equal(await page.locator('.crosshair').count(),0);
    for (const id of ['fence','target']) {
      const button=page.locator('#'+id+'-tab');
      assert.ok(await button.isVisible());
      assert.equal(await button.getAttribute('aria-pressed'),String(id===tool));
    }
  };
  await expectTool(null);
  assert.equal(await page.locator('#inspector').isVisible(),false);
  await page.locator('#fence-tab').click();
  await expectTool('fence');
  for(const [x,y] of [[280,240],[430,240],[395,370],[310,375]]) await map.click({position:{x,y}});
  await page.locator('#target-tab').click(); await expectTool('target');
  await page.locator('#fence-tab').click(); await expectTool('fence');
  assert.equal(await page.locator('#hint').innerText(),'4 个顶点');
  await page.locator('#style-trigger').click();
  assert.equal(await page.locator('#style-list input:checked').inputValue(), 'bright');
  await page.locator('.style-card').filter({hasText:'峡湾蓝'}).click();
  assert.equal(await page.locator('#style-status').innerText(), '当前显示标准地图');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#hint').innerText(), '4 个顶点');
  await page.locator('#undo').click(); await page.locator('#finish').click();
  await page.locator('#feature-name').fill('测试围栏');
  const readFeature=async()=>{
    await page.locator('#preview').click();
    const value=JSON.parse(await page.locator('#json-text').inputValue());
    await page.locator('#json-dialog button').click();
    return value;
  };
  const fence=await readFeature();
  assert.equal(fence.geometry.coordinates[0].length,4);
  assert.equal(fence.properties.coordinateSystem,'WGS84');
  await page.locator('#edit').click();
  await expectTool('fence');
  await page.locator('#vertex-tools summary').click();
  await page.locator('#vertex').selectOption('1'); await page.locator('#replace-vertex').click();
  await page.locator('#cancel').click();
  assert.deepEqual(await readFeature(),fence);
  await page.locator('#edit').click();
  const handle=page.locator('.studio-map-midpoint').first();
  const box=await handle.boundingBox();
  assert.ok(box);
  const mx=box.x+box.width/2, my=box.y+box.height/2;
  await page.mouse.move(mx,my); await page.mouse.down();
  await page.mouse.move(mx+12,my-16,{steps:8}); await page.mouse.up();
  assert.equal(await page.locator('#vertex option').count(),4);
  await page.locator('#cancel').click();
  await page.locator('#format').selectOption('legacy');
  assert.equal((await readFeature()).properties.coordinateSystem,'GCJ-02');
  await page.locator('#format').selectOption('general');
  assert.equal((await readFeature()).properties.coordinateSystem,'WGS84');
  await page.locator('#format').selectOption('device');
  await page.locator('#target-tab').click();
  const marker = page.locator('.leaflet-marker-icon[alt="查看目标点"]');
  const pan = async () => {
    const box = await map.boundingBox();
    const x = box.x + box.width * 0.35, y = box.y + box.height * 0.4;
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+65,y-35,{steps:8}); await page.mouse.up();
    // Wait for any inertia before tapping the new location.
    await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));
  };
  assert.equal(await page.locator('#use-center').isVisible(),false);
  await pan();
  assert.equal(await page.locator('#inspector').isVisible(),false);
  const tapTarget = async (x,y,panelOpen = true) => {
    const mapBox = await map.boundingBox();
    await map.click({position:{x,y}});
    await page.locator('#inspector').waitFor({state:panelOpen?'visible':'hidden'});
    const pin = await marker.boundingBox();
    assert.ok(Math.abs(pin.x+12-mapBox.x-x)<2 && Math.abs(pin.y+41-mapBox.y-y)<2,
      'The foot of the saved pin should sit on the tapped map pixel. ' + JSON.stringify({pin,mapBox,x,y}));
  };
  await tapTarget(270,130);
  await expectTool('target');
  await page.locator('#feature-name').fill('校园南门');
  const originalTarget = await readFeature();
  assert.equal(await page.getByRole('button',{name:'更改位置',exact:true}).count(),0);
  await pan();
  assert.deepEqual(await readFeature(),originalTarget);
  await tapTarget(415,205);
  assert.notDeepEqual((await readFeature()).geometry.coordinates,originalTarget.geometry.coordinates);
  await page.locator('#close-sheet').click();
  await expectTool('target');
  await tapTarget(470,230,false);
  await marker.click();
  const target=await readFeature(); assert.equal(target.geometry.type,'Point');
  assert.notDeepEqual(target.geometry.coordinates,originalTarget.geometry.coordinates);
  assert.equal(target.properties.name,'校园南门');
  await page.locator('#fence-tab').click(); assert.deepEqual(await readFeature(),fence);
  await expectTool('fence');
  await map.click({position:{x:280,y:220}});
  assert.equal(await marker.evaluate(el=>el.classList.contains('leaflet-interactive')),false);
  await page.locator('#target-tab').click(); await expectTool('target');
  assert.deepEqual(await readFeature(),target);
  await page.locator('#fence-tab').click();
  assert.equal(views,1);
  for(const [width,height] of [[375,812],[812,375]]) {
    await page.setViewportSize({width,height});
    await expectTool('fence');
    await page.locator('#fit').click();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    const polygon = await page.locator('#map .leaflet-overlay-pane path').first().boundingBox();
    const sheet = await page.locator('#inspector').boundingBox();
    assert.ok(polygon && sheet);
    assert.ok(width < height ? polygon.y + polygon.height <= sheet.y : polygon.x + polygon.width <= sheet.x,
      'The property sheet must leave the entire fitted fence visible.');
  }
  rejects=true;
  await page.reload(); await page.locator('#fence-tab').click();
  assert(await page.locator('#cancel').isVisible());
  await page.locator('#style-trigger').click();
  assert.equal(await page.locator('#style-list input:checked').inputValue(), 'fiord');
  await page.locator('#style-reset').click();
  assert.equal(await page.locator('#style-list input:checked').inputValue(), 'bright');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#views').isVisible(),false);
  const deviceHtml=await readFile(new URL('../../main/config_page.html',import.meta.url),'utf8');
  const disabled={type:'Feature',properties:{name:'',enabled:false,coordinateSystem:'WGS84'},geometry:null};
  const writes=[];
  await page.route('**/device/',r=>r.fulfill({contentType:'text/html',body:deviceHtml}));
  await page.route('**/api/v1/**',r=>{
    if(r.request().method()==='GET') return r.fulfill({json:r.request().url().endsWith('/status')?
      {ok:true,ssid:'test',revision:1,fences:[]}:disabled});
    const body=r.request().postDataJSON(); writes.push(body); return r.fulfill({json:body});
  });
  await page.goto(base+'/device/');
  for(const [slot,feature] of [['target',target],['fence1',fence]]) {
    if(slot==='target') await page.locator('#method-json').click();
    else await page.getByRole('tab',{name:'围栏 1',exact:true}).click();
    await page.locator('#'+slot+'-json').fill(JSON.stringify(feature));
    const response=page.waitForResponse(r=>r.request().method()!=='GET' && r.url().includes('/api/v1/'));
    await page.locator('[data-save="'+slot+'"]').last().click(); await response;
    assert.deepEqual(writes.at(-1),feature);
  }
  assert.deepEqual(errors,[]);
  console.log('Browser PASS: Pages subpath, search, draw, undo, edit cancellation, Target, counter isolation, mobile, firmware import.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  db.close();
}
