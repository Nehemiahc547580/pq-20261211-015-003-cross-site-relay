import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {bundle} from '../lab/compile.js';
import {budget} from '../lab/budget.js';
import {kind, phases, waterfall, stability} from '../lab/trace.js';
import {temp, web} from './harness.js';

test('both release builds ship the identical HTML and all deferred modules are independently addressable', async t => {
  const folder = await temp(t);
  const manifest = await bundle(folder);
  const demand = budget(manifest);
  assert.ok(demand.split.bytes < demand.single.bytes * .7);
  assert.ok(demand.split.bytes <= 10500, '拆包首屏脚本不得高于 10,500 字节');
  assert.ok(demand.split.gzip < demand.single.gzip);
  const {fetchAt} = await web(t, join(folder, 'split'));
  const shell = await fetchAt('/');
  assert.equal(shell.status, 200);
  assert.equal(await shell.text(), await readFile(join(folder, 'single', 'index.html'), 'utf8'));
  const source = manifest.split.find(item => item.url === 'main.js');
  const targets = ['calendar', 'ticket', 'history', 'staff', 'report', 'suggestions', 'assist'];
  for (const target of targets) {
    assert.equal(source.sources.includes('web/' + target + '.js'), false);
    const chunk = manifest.split.find(item => item.sources.includes('web/' + target + '.js'));
    assert.ok(demand.delayed.find(item => item.url === chunk.url));
    const served = await fetchAt('/' + chunk.url);
    assert.equal(served.status, 200);
    assert.match(served.headers.get('cache-control'), /immutable/u);
    const bits = Buffer.from(await served.arrayBuffer());
    assert.equal(bits.length, chunk.bytes);
    assert.equal(createHash('sha256').update(bits).digest('hex'), chunk.sha256);
  }
});

test('profile preserves phase order and separates capacity, entry, queue and personal history', () => {
  const raw = [
    {phase: 'entry', path: '/main.js', started: 0, status: 200, wire: 100},
    {phase: 'schedule', path: '/api/slots/grove', started: .08, status: 200, wire: 200},
    {phase: 'desk', path: '/api/desk/grove', started: .2, status: 200, wire: 280},
    {phase: 'history', path: '/api/ticket/aa/history', started: .25, status: 404, wire: 80},
    {phase: 'history', path: '/api/ticket/bb/history', started: .29, wire: 0, error: 'aborted'},
    {phase: 'history', path: '/api/ticket/cc/history', started: .41, status: 200, wire: 230},
  ];
  const requests = raw.map(item => ({...item, category: kind(item.path)}));
  const result = phases(requests);
  assert.deepEqual(result.entry.script, {count: 1, wire: 100, failed: 0});
  assert.equal(result.entry.history, undefined);
  assert.equal(result.schedule.capacity.wire, 200);
  assert.equal(result.desk.queue.wire, 280);
  assert.deepEqual(result.history.history, {count: 3, wire: 310, failed: 2});
  assert.deepEqual(waterfall(requests.toReversed()).map(entry => entry.atMs), [0, 80, 200, 250, 290, 410]);
  assert.equal(stability([]), 0);
  assert.equal(stability([{at: 0, value: .02}, {at: 200, value: .03}, {at: 2000, value: .03}]), .05);
});
