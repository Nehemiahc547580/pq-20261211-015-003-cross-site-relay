import assert from 'node:assert/strict';
import {compareOffers} from './competition.js';

const marked = (page, key, value) => page.locator('[data-' + key + (value ? '="' + value + '"' : '') + ']');

async function tap(page, key, value) {
  await marked(page, key, value).click();
}

async function result(page, command, target, status = 201) {
  const wait = page.waitForResponse(reply => reply.url().endsWith('/api/actions/' + command));
  await target.click();
  const response = await wait;
  assert.equal(response.status(), status, await response.text());
  const body = await response.json();
  const pattern = status < 300 ? /办理已确认|原办理结果/u : /已满|更新|过期/u;
  await page.getByRole('status').filter({hasText: pattern}).waitFor();
  return body;
}

async function retrieve(page, id) {
  await page.getByRole('button', {name: '找回预约卡'}).click();
  await page.getByLabel('到场代码').fill(id);
  await page.getByRole('button', {name: '查找预约'}).click();
  await marked(page, 'code', id).waitFor();
}

async function move(page, reserved) {
  await tap(page, 'move');
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  const receipt = await result(page, 'move', marked(page, 'slot', 'grove-c'));
  assert.equal(receipt.ticket.key, reserved.key);
  assert.equal(receipt.ticket.revision, 1);
  assert.equal(receipt.ticket.slot, 'grove-c');
  return receipt.ticket;
}

async function advance(page) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await page.getByLabel('推进演示时钟').fill('08:22');
  const response = await result(page, 'advance', marked(page, 'clock'));
  assert.equal(response.now, 502);
}

async function lostArrival(page) {
  let first;
  await page.route('**/api/actions/arrive', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    first = await response.json();
    await route.abort('failed');
  }, {times: 1});
  await tap(page, 'arrive');
  const resume = page.getByRole('button', {name: '确认刚才的操作'});
  await resume.waitFor();
  const restored = await result(page, 'arrive', resume, 200);
  assert.deepEqual(restored, {...first, reused: true});
  return restored.ticket;
}

async function downloadReport(page) {
  const trigger = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载本班小结'}).click();
  const file = await trigger;
  const input = await file.createReadStream();
  const parts = [];
  for await (const piece of input) parts.push(piece);
  assert.equal(file.suggestedFilename(), 'grove-c.txt');
  return Buffer.concat(parts).toString('utf8');
}

async function takeOther(client, origin) {
  const response = await client.post(origin + '/api/actions/book', {
    headers: {'x-operation': 'competing-worker'},
    data: {role: 'parcel', slot: 'grove-c'},
  });
  assert.equal(response.status(), 201);
  return (await response.json()).ticket;
}

export async function walk(page, monitor, origin) {
  await page.goto(origin, {waitUntil: 'load'});
  await marked(page, 'site', 'grove').waitFor();
  const initial = await monitor.metrics();
  const competition = await compareOffers(page, origin, monitor);
  monitor.boundary('choice');
  await tap(page, 'site', 'grove');
  await marked(page, 'calendar', 'grove').waitFor();
  const role = page.getByLabel('岗位');
  await role.selectOption('driver');
  await tap(page, 'filter');
  await page.getByText('与岗位不匹配').first().waitFor();
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  await role.selectOption('parcel');
  await tap(page, 'filter');
  await marked(page, 'slot', 'grove-b').waitFor();

  monitor.boundary('booking');
  const reserved = (await result(page, 'book', marked(page, 'slot', 'grove-b'))).ticket;
  assert.equal(reserved.state, 'booked');
  assert.equal(await marked(page, 'arrive').isDisabled(), true);
  monitor.boundary('move');
  const moved = await move(page, reserved);
  const other = await takeOther(page.request, origin);
  assert.notEqual(other.key, moved.key);

  monitor.boundary('shift');
  await advance(page);
  await retrieve(page, moved.key);
  const first = await lostArrival(page);
  assert.equal(first.number, 1);
  await page.getByRole('button', {name: '现场工作台'}).click();
  await tap(page, 'assist');
  await page.getByLabel('到场代码').fill(other.key);
  await page.getByRole('button', {name: '核对票证'}).click();
  const second = (await result(page, 'arrive', marked(page, 'assist-arrive'))).ticket;
  assert.equal(second.number, 2);

  monitor.boundary('queue');
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'call', '2').waitFor();
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);
  await result(page, 'call', marked(page, 'call', '1'));
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);
  const ended = (await result(page, 'finish', marked(page, 'finish', '1'))).ticket;
  assert.equal(ended.state, 'served');
  assert.equal(await marked(page, 'call', '2').isEnabled(), true);

  monitor.boundary('summary');
  await tap(page, 'report');
  await tap(page, 'report-slot', 'grove-c');
  const output = await downloadReport(page);
  assert.match(output, /改签转入 1/u);
  assert.match(output, /办结 1/u);

  monitor.boundary('history');
  await retrieve(page, moved.key);
  await tap(page, 'history', moved.key);
  await marked(page, 'history-event', 'finish').waitFor();
  const actions = await page.locator('[data-history-event]').allTextContents();
  return {initial, end: await monitor.metrics(), requests: monitor.rows(),
    result: {competition, actions, first: first.number, second: second.number, stage: ended.state, summary: output}};
}
