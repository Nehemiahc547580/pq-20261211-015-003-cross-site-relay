import assert from 'node:assert/strict';

const marked = (page, key, value) =>
  page.locator('[data-' + key + (value === undefined || value === null ? '' : '="' + value + '"') + ']');

async function actionBody(page, command, locator, status = 201) {
  const wait = page.waitForResponse(reply => reply.url().endsWith('/api/actions/' + command));
  await locator.click();
  const response = await wait;
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

async function actionError(page, command, locator, code) {
  const wait = page.waitForResponse(reply => reply.url().endsWith('/api/actions/' + command));
  await locator.click();
  const response = await wait;
  assert.equal(response.status(), 409, await response.text());
  const body = await response.json();
  assert.equal(body.code, code);
  return body;
}

async function advanceClock(page, text, minute) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await page.locator('input[name="minute"]').fill(text);
  const body = await actionBody(page, 'advance', marked(page, 'clock'));
  assert.equal(body.now, minute);
}

async function openDesk(page, site) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await page.locator('select[name="staff-site"]').selectOption(site);
  await marked(page, 'desk', site).waitFor();
}

async function retrieve(page, code) {
  await page.getByRole('button', {name: '找回预约卡'}).click();
  await page.getByLabel('到场代码').fill(code);
  await page.getByRole('button', {name: '查找预约'}).click();
  await marked(page, 'code', code).waitFor();
}

async function bookFirst(page, site, slot, role) {
  await marked(page, 'site', site).click();
  await marked(page, 'calendar', site).waitFor();
  if (role) {
    await page.getByLabel('岗位').selectOption(role);
    await marked(page, 'filter').click();
  }
  await marked(page, 'slot', slot).waitFor();
  const body = await actionBody(page, 'book', marked(page, 'slot', slot));
  await page.getByRole('status').filter({hasText: /办理已确认/u}).waitFor();
  return body.ticket;
}

async function downloadSheet(page, site, slot) {
  await openReport(page, site);
  await marked(page, 'report-slot', slot).click();
  const link = page.getByRole('link', {name: '下载本班小结'});
  await link.waitFor();
  const trigger = page.waitForEvent('download');
  await link.click();
  const file = await trigger;
  const stream = await file.createReadStream();
  const pieces = [];
  for await (const piece of stream) pieces.push(piece);
  return Buffer.concat(pieces).toString('utf8');
}

async function openReport(page, site) {
  await openDesk(page, site);
  await marked(page, 'report').click();
  await marked(page, 'report-slot').first().waitFor();
}

async function downloadPass(page) {
  const link = page.getByRole('link', {name: '下载预约卡'});
  await link.waitFor();
  const trigger = page.waitForEvent('download');
  await link.click();
  const file = await trigger;
  const stream = await file.createReadStream();
  const pieces = [];
  for await (const piece of stream) pieces.push(piece);
  return Buffer.concat(pieces).toString('utf8');
}

async function assertFitNarrow(page, label) {
  const size = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert.equal(size.scroll, size.width, '388px 窄屏出现横向滚动：' + label + ' ' + JSON.stringify(size));
}

export async function walkRelay(page, monitor, origin) {
  await page.goto(origin, {waitUntil: 'load'});
  await marked(page, 'site', 'hall').waitFor();
  const initial = await monitor.metrics();

  monitor.boundary('booking');
  const a = await bookFirst(page, 'hall', 'hall-a');
  const b = await bookFirst(page, 'grove', 'grove-b');
  const c = await bookFirst(page, 'river', 'river-a', 'driver');

  monitor.boundary('desk');
  await advanceClock(page, '07:51', 471);

  // 普通访客查票 + 排定接力段：这一整段不得出现现场队列或班次小结请求。
  monitor.boundary('visitor');
  await retrieve(page, a.key);
  await marked(page, 'arrive').waitFor();
  const arrA = await actionBody(page, 'arrive', marked(page, 'arrive'));
  assert.equal(arrA.ticket.number, 1);
  await marked(page, 'relay-add').waitFor();

  await marked(page, 'relay-add').click();
  await marked(page, 'relay-planner').waitFor();
  assert.equal(await marked(page, 'relay-planner').getAttribute('data-relay-mode'), 'create');
  // 首站是白沙 hall；默认列表第一站 grove 的早班不满足 15 分钟间隔，按钮须禁用并说明。
  // grove-b 已被本流程的 B 首段占用（显示已满），这里用空闲且过早的 grove-c 验证间隔提示。
  await marked(page, 'relay-slot', 'grove-c').waitFor();
  assert.equal(await marked(page, 'relay-slot', 'grove-c').isDisabled(), true);
  assert.match(await marked(page, 'relay-slot-state', 'grove-c').textContent(), /转场不足/u);
  await page.getByLabel('接力服务点').selectOption('river');
  await marked(page, 'relay-slot', 'river-c').waitFor();
  assert.equal(await marked(page, 'relay-slot', 'river-c').isEnabled(), true);
  await assertFitNarrow(page, '接力选班器');
  const relayCreate = await actionBody(page, 'relay', marked(page, 'relay-slot', 'river-c'));
  assert.equal(relayCreate.ticket.relay.slot, 'river-c');
  const relayAId = relayCreate.ticket.relay.id;
  await marked(page, 'relay-card').waitFor();
  assert.equal(await marked(page, 'relay-card').getAttribute('data-relay-state'), 'booked');
  await assertFitNarrow(page, '接力预约卡');

  // 接力段未签到前单独改签：river-c -> river-b（同样满足间隔）。
  await marked(page, 'relay-move').click();
  await marked(page, 'relay-planner').waitFor();
  assert.equal(await marked(page, 'relay-planner').getAttribute('data-relay-mode'), 'move');
  await page.getByLabel('接力服务点').selectOption('river');
  await marked(page, 'relay-slot', 'river-c').waitFor();
  assert.equal(await marked(page, 'relay-slot', 'river-c').isDisabled(), true); // 当前班不可再选
  await marked(page, 'relay-slot', 'river-b').waitFor();
  await assertFitNarrow(page, '接力改签器');
  const relayMove = await actionBody(page, 'relaymove', marked(page, 'relay-slot', 'river-b'));
  assert.equal(relayMove.ticket.relay.slot, 'river-b');
  assert.equal(relayMove.ticket.relay.revision, 1);
  await marked(page, 'relay-card').waitFor();

  monitor.boundary('desk');
  await advanceClock(page, '08:21', 501);

  monitor.boundary('visitor');
  await retrieve(page, c.key);
  const arrC = await actionBody(page, 'arrive', marked(page, 'arrive'));
  assert.equal(arrC.ticket.number, 1); // 新汀中转站本站 1 号
  await marked(page, 'relay-add').click();
  await marked(page, 'relay-planner').waitFor();
  await page.getByLabel('接力服务点').selectOption('hall');
  await marked(page, 'relay-slot', 'hall-d').waitFor();
  const cRelay = await actionBody(page, 'relay', marked(page, 'relay-slot', 'hall-d'));
  assert.equal(cRelay.ticket.relay.slot, 'hall-d');
  await marked(page, 'relay-cancel').click();
  await marked(page, 'relay-cancel-confirm').waitFor();
  const cCancel = await actionBody(page, 'relaycancel', marked(page, 'relay-cancel-confirm'));
  assert.equal(cCancel.ticket.relay.state, 'cancelled');

  await retrieve(page, b.key);
  const arrB = await actionBody(page, 'arrive', marked(page, 'arrive'));
  assert.equal(arrB.ticket.number, 1); // 榆桥园区本站 1 号

  // 办结 B 的首段，随后按“实际办结 + 15 分钟”规则选 hall-c。
  monitor.boundary('desk');
  await openDesk(page, 'grove');
  await marked(page, 'call', '1').waitFor();
  await actionBody(page, 'call', marked(page, 'call', '1'));
  await marked(page, 'finish', '1').waitFor();
  await actionBody(page, 'finish', marked(page, 'finish', '1'));

  // 办结 C 的首段，清空 river 本站队列（C 的接力已取消）。
  await openDesk(page, 'river');
  await marked(page, 'call', '1').waitFor();
  await actionBody(page, 'call', marked(page, 'call', '1'));
  await marked(page, 'finish', '1').waitFor();
  await actionBody(page, 'finish', marked(page, 'finish', '1'));

  monitor.boundary('visitor');
  await retrieve(page, b.key);
  await marked(page, 'stage', 'served').waitFor();
  await marked(page, 'relay-add').click();
  await marked(page, 'relay-planner').waitFor();
  await page.getByLabel('接力服务点').selectOption('hall');
  await marked(page, 'relay-slot', 'hall-b').waitFor();
  assert.equal(await marked(page, 'relay-slot', 'hall-b').isDisabled(), true); // 510 < 501+15
  await marked(page, 'relay-slot', 'hall-c').waitFor();
  assert.equal(await marked(page, 'relay-slot', 'hall-c').isEnabled(), true);
  const bRelay = await actionBody(page, 'relay', marked(page, 'relay-slot', 'hall-c'));
  assert.equal(bRelay.ticket.relay.slot, 'hall-c');
  const relayBId = bRelay.ticket.relay.id;

  // 08:55：A 的接力 river-b 已在签到窗内，但 A 首段仍在等候 -> 必须拒绝。
  monitor.boundary('desk');
  await advanceClock(page, '08:55', 535);

  monitor.boundary('visitor');
  await retrieve(page, a.key);
  await marked(page, 'relay-arrive').waitFor();
  assert.equal(await marked(page, 'relay-arrive').isDisabled(), false);
  const blocked = await actionError(page, 'relayarrive', marked(page, 'relay-arrive'), 'first_not_finished');
  await page.getByRole('status').filter({hasText: /先完成前一段|首段尚未办结/u}).waitFor();
  assert.equal(await marked(page, 'relay-number').getAttribute('data-relay-number'), '0');

  // 现场协助签到同样必须拦住：新汀工作台核对 A 的代码，不出现签到按钮。
  monitor.boundary('assist');
  await openDesk(page, 'river');
  await marked(page, 'assist').click();
  await page.getByLabel('到场代码').fill(a.key);
  await page.getByRole('button', {name: '核对票证'}).click();
  await marked(page, 'assist-blocked', 'first_not_finished').waitFor();
  assert.equal(await marked(page, 'assist-arrive').count(), 0);
  await assertFitNarrow(page, '接力站协助签到');

  // 办结 A 的首段（白沙 hall 本站 1 号）。
  monitor.boundary('desk');
  await openDesk(page, 'hall');
  await marked(page, 'call', '1').waitFor();
  await actionBody(page, 'call', marked(page, 'call', '1'));
  await marked(page, 'finish', '1').waitFor();
  const aFirstDone = await actionBody(page, 'finish', marked(page, 'finish', '1'));
  assert.equal(aFirstDone.ticket.state, 'served');

  // 两段接力分别在各自接力站签到，号码按本站顺序独立发放。
  monitor.boundary('visitor');
  await retrieve(page, a.key);
  const aRelayArr = await actionBody(page, 'relayarrive', marked(page, 'relay-arrive'));
  assert.equal(aRelayArr.ticket.relay.number, 2); // river 序列：C 首段 #1 已办结
  assert.equal(aRelayArr.ticket.number, 1);      // hall 首段号码不变

  await retrieve(page, b.key);
  const bRelayArr = await actionBody(page, 'relayarrive', marked(page, 'relay-arrive'));
  assert.equal(bRelayArr.ticket.relay.number, 2); // hall 序列：A 首段 #1 已办结
  assert.equal(bRelayArr.ticket.number, 1);       // grove 首段号码不变

  monitor.boundary('desk');
  await advanceClock(page, '09:05', 545);

  await openDesk(page, 'river');
  await marked(page, 'call', '2').waitFor();
  assert.equal(await marked(page, 'call', '2').isDisabled(), false);
  await actionBody(page, 'call', marked(page, 'call', '2'));
  await marked(page, 'finish', '2').waitFor();
  const aRelayDone = await actionBody(page, 'finish', marked(page, 'finish', '2'));
  assert.equal(aRelayDone.ticket.relay.state, 'served');

  await openDesk(page, 'hall');
  await marked(page, 'call', '2').waitFor();
  await actionBody(page, 'call', marked(page, 'call', '2'));
  await marked(page, 'finish', '2').waitFor();
  const bRelayDone = await actionBody(page, 'finish', marked(page, 'finish', '2'));
  assert.equal(bRelayDone.ticket.relay.state, 'served');

  // 两站（及首站）班次小结导出，内容跨整包/拆包必须逐字一致。
  monitor.boundary('summary');
  const sheets = {
    riverB: await downloadSheet(page, 'river', 'river-b'),
    riverC: await downloadSheet(page, 'river', 'river-c'),
    hallC: await downloadSheet(page, 'hall', 'hall-c'),
    hallA: await downloadSheet(page, 'hall', 'hall-a'),
    groveB: await downloadSheet(page, 'grove', 'grove-b'),
    hallD: await downloadSheet(page, 'hall', 'hall-d'),
  };
  assert.match(sheets.riverB, /改签转入 1/u);
  assert.match(sheets.riverB, /签到 1/u);
  assert.match(sheets.riverB, /受理 1/u);
  assert.match(sheets.riverB, /办结 1/u);
  assert.match(sheets.riverB, /已办结 1/u);
  assert.match(sheets.riverC, /预约 1/u);
  assert.match(sheets.riverC, /改签转出 1/u);
  assert.match(sheets.hallC, /预约 1/u);
  assert.match(sheets.hallC, /08:55 · 签到 · 2 号/u);
  assert.match(sheets.hallC, /09:05 · 办结 · 2 号/u);
  assert.match(sheets.hallA, /07:51 · 签到 · 1 号/u);
  assert.match(sheets.hallA, /08:55 · 办结 · 1 号/u);
  assert.match(sheets.groveB, /08:21 · 签到 · 1 号/u);
  assert.match(sheets.groveB, /08:21 · 办结 · 1 号/u);
  assert.match(sheets.hallD, /预约 1/u);
  assert.match(sheets.hallD, /取消 1/u);

  // 同一张 16 位代码的文本预约卡同时保留首段办结与接力段办结。
  monitor.boundary('history');
  await retrieve(page, a.key);
  const passText = await downloadPass(page);
  const passChecks = {
    codeLine: new RegExp('到场代码 ' + a.key, 'u').test(passText),
    firstDone: /当前状态 已办结/u.test(passText),
    firstNumber: /排队号 1/u.test(passText),
    relayHeading: /跨站接力段 1 · 同一代码/u.test(passText),
    relayDone: /接力状态 已办结/u.test(passText),
    relayNumber: /接力站排队号 2/u.test(passText),
    firstJournal: /首段办理记录/u.test(passText),
    relayJournal: /接力办理记录/u.test(passText),
    firstFinish: /08:55 · 办结 · 白沙服务点/u.test(passText),
    relayFinish: /09:05 · 办结 · 新汀中转站/u.test(passText),
  };
  assert.ok(Object.values(passChecks).every(Boolean), JSON.stringify(passChecks));

  await marked(page, 'history', a.key).click();
  await marked(page, 'history-event', 'finish').first().waitFor();
  const historyTexts = await page.locator('[data-history-event]').allTextContents();
  const historyLegs = await page.locator('[data-history-event]').evaluateAll(
    nodes => nodes.map(node => node.getAttribute('data-history-leg')));
  assert.equal(historyLegs.length, 9); // 4 first-leg actions + 5 relay actions (book/move/arrive/call/finish)
  assert.equal(historyLegs.filter(leg => leg === 'relay').length, 5);
  assert.ok(historyTexts.some(text => text.includes('取得预约（接力段）')));
  assert.ok(historyTexts.some(text => text.includes('现场办结（接力段）')));
  await assertFitNarrow(page, '合并办理记录');
  const end = await monitor.metrics();

  return {
    initial, end, requests: monitor.rows(),
    result: {
      slots: {a: a.slot, b: b.slot, c: c.slot},
      firstNumbers: {a: arrA.ticket.number, b: arrB.ticket.number, c: arrC.ticket.number},
      relay: {
        aCreated: relayCreate.ticket.relay.slot,
        aMoved: relayMove.ticket.relay.slot,
        cCancelled: cCancel.ticket.relay.state,
        bCreated: bRelay.ticket.relay.slot,
        aGateCode: blocked.code,
        aRelayNumber: aRelayArr.ticket.relay.number,
        bRelayNumber: bRelayArr.ticket.relay.number,
        aDone: aRelayDone.ticket.relay.state,
        bDone: bRelayDone.ticket.relay.state,
        relayAId: relayAId ? 'present' : 'missing',
        relayBId: relayBId ? 'present' : 'missing',
      },
      sheets, passChecks, historyTexts, historyLegs,
    },
  };
}
