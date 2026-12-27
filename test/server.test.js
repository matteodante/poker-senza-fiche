import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'poker-'));
process.env.PORT = '0';
writeFileSync(join(dir, 'Vecchio-1.json'), '{"rev":1,"state":null,"history":[]}');
const { server } = await import('../server.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const U = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });
const post = async (p, b) => { const r = await fetch(U + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, ...await r.json() }; };
const get = async p => (await fetch(U + p)).json();
const create = async (names, mode) => (await post('/api/tavoli', { names, mode })).code;

test('ogni tavolo è separato e ha un codice non indovinabile', async () => {
  const a = await create(['A', 'B', 'C']), b = await create(['X', 'Y'], 'teresina');
  assert.match(a, /^[a-z2-9]{10}$/); assert.notEqual(a, b);
  await post(`/api/${a}/mossa`, { rev: 1, action: { type: 'start' } });
  const [sa, sb] = [await get(`/api/${a}/stato`), await get(`/api/${b}/stato`)];
  assert.equal(sa.handNo, 1); assert.equal(sb.handNo, 0); assert.equal(sb.mode, 'teresina');
  assert.equal(JSON.parse(readFileSync(join(dir, a + '.json'))).rev, 2);
});
test('dati non validi e tavoli inesistenti', async () => {
  assert.equal((await post('/api/tavoli', { names: ['Solo'] })).status, 400);
  assert.equal((await post('/api/tavoli', { names: ['A', 'B'], mode: 'boh' })).status, 400);
  for (const p of ['/t/nonesiste', '/api/nonesiste/stato', '/api/..%2f..%2fpackage/stato', '/dati', '/api/vecchio-1/stato']) assert.equal((await fetch(U + p)).status, 404, p);
  assert.equal(readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0);
});
test('due mosse sulla stessa revisione: ne vale una', async () => {
  const c = await create(['A', 'B', 'C']);
  const r = await Promise.all([1, 2].map(() => post(`/api/${c}/mossa`, { rev: 1, action: { type: 'start' } })));
  assert.deepEqual(r.map(x => x.status).sort(), [200, 409]);
});
test('chi aspetta riceve subito le fiche toccate da un altro telefono', async () => {
  const c = await create(['A', 'B']);
  const { seq } = await get(`/api/${c}/attendi?by=uno&seq=0`), wait = get(`/api/${c}/attendi?by=uno&seq=${seq}`);
  await post(`/api/${c}/bozza`, { rev: 1, draft: { add: 50, step: 0, wins: [], by: 'due' } });
  assert.equal((await wait).draft.add, 50);
});
test('i primi link portano al loro tavolo', async () => {
  const r = await fetch(U + '/?k=Vecchio-1', { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/t/Vecchio-1');
});
