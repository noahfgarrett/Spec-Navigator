import test from 'node:test';
import assert from 'node:assert/strict';
import { createScanScheduler } from '../../src/scanScheduler.mjs';

test('burst of 50 requests runs once', async (t) => { t.mock.timers.enable({apis:['setTimeout']}); let runs=0; const s=createScanScheduler({debounceMs:2000, run:async()=>{runs++;}}); for (let i=0;i<50;i++) s.request(); t.mock.timers.tick(2000); await Promise.resolve(); assert.equal(runs,1); });
test('request during a run causes exactly one follow-up, never overlap', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0, concurrent = 0, maxConcurrent = 0, release;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); await new Promise(r => { release = r; }); concurrent--; }});
  s.request(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(s.running, true);
  s.request(); s.request(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(runs, 1);
  release(); await Promise.resolve(); await Promise.resolve(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(runs, 2); assert.equal(maxConcurrent, 1);
});

test('nothing runs before the debounce elapses', (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; }});
  s.request(); t.mock.timers.tick(1999);
  assert.equal(runs, 0);
});
test('each request restarts the debounce', (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; }});
  s.request(); t.mock.timers.tick(1500); s.request(); t.mock.timers.tick(1500);
  assert.equal(runs, 0);
  t.mock.timers.tick(500);
  assert.equal(runs, 1);
});
test('an immediate request runs without waiting for the debounce', (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; }});
  s.request({immediate:true});
  assert.equal(runs, 1);
});
test('an immediate request during a run waits for it, then runs once', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0, release;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; await new Promise(r => { release = r; }); }});
  s.request({immediate:true});
  s.request({immediate:true});
  assert.equal(runs, 1);
  release(); await Promise.resolve(); await Promise.resolve();
  assert.equal(runs, 2);
});
test('a failing run does not stop later runs', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0;
  const s = createScanScheduler({debounceMs:10, run:async () => { runs++; throw new Error('scan failed'); }});
  s.request({immediate:true}); await Promise.resolve(); await Promise.resolve();
  assert.equal(s.running, false);
  s.request({immediate:true}); await Promise.resolve();
  assert.equal(runs, 2);
});
test('a run that throws synchronously is contained', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  const s = createScanScheduler({debounceMs:10, run:() => { throw new Error('sync failure'); }});
  s.request({immediate:true}); await Promise.resolve(); await Promise.resolve();
  assert.equal(s.running, false);
});
test('dispose cancels a pending request and ignores later ones', (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; }});
  s.request(); s.dispose(); t.mock.timers.tick(2000); s.request({immediate:true}); t.mock.timers.tick(2000);
  assert.equal(runs, 0);
});
test('dispose during a run drops the queued follow-up', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0, release;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; await new Promise(r => { release = r; }); }});
  s.request({immediate:true}); s.request({immediate:true}); s.dispose();
  release(); await Promise.resolve(); await Promise.resolve(); t.mock.timers.tick(2000);
  assert.equal(runs, 1);
});
