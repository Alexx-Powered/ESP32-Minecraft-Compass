import test from 'node:test';
import assert from 'node:assert/strict';
import { localPlaces, findPlaces } from './search.js';
import { legacyFence } from './legacy.js';

test('coordinate jump and campus aliases resolve without HTTP', async () => {
  assert.deepEqual(localPlaces(' [116.3346721, 39.9846008] ')[0].point,[116.3346721,39.9846008]);
  assert.deepEqual(localPlaces('-73.1，40')[0].point,[-73.1,40]);
  assert.throws(()=>localPlaces('121,91'));
  assert.equal((await findPlaces('北航',''))[0].name,'北京航空航天大学（学院路校区）');
});
test('address results ignore malformed features and reuse successful queries', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('q'),'Berlin');
    return Response.json({features:[{geometry:{type:'Point',coordinates:[13.4,52.5]},properties:{name:'Berlin'}},
      {geometry:{type:'Point',coordinates:[0,91]}}]});
  });
  for(let i=0;i<2;i++) assert.equal((await findPlaces('Berlin','https://example.invalid/api/')).length,1);
  assert.equal(fetch.mock.callCount(),1);
});
test('legacy export keeps the original WGS84 feature untouched', () => {
  const point=[116.3346721,39.9846008];
  const source={properties:{coordinateSystem:'WGS84'},geometry:{type:'Polygon',coordinates:[[point,[116.33,39.98],[116.34,39.98],point]]}};
  const value=legacyFence(source);
  const ring=value.geometry.coordinates[0];
  assert.deepEqual(ring[0],ring.at(-1));
  assert.equal(value.properties.coordinateSystem,'GCJ-02');
  assert.notDeepEqual(ring[0],point);
  assert.deepEqual(source.geometry.coordinates[0][0],[116.3346721,39.9846008]);
});
