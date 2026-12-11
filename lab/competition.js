import assert from 'node:assert/strict';

function offer(context, origin, key, slot) {
  return context.request.post(origin + '/api/actions/book', {
    data: {slot, role: 'parcel'}, headers: {'x-operation': key},
  });
}

export async function compareOffers(page, origin, monitor) {
  monitor.boundary('alternatives');
  await page.getByRole('button', {name: '跨站找时间'}).click();
  await page.getByLabel('最早可到').fill('08:00');
  await page.getByLabel('最迟离开').fill('09:00');
  await page.getByLabel('优先服务点').selectOption('grove');
  await page.locator('[data-alternatives]').click();
  const candidate = page.locator('[data-alternative="grove"]');
  await candidate.waitFor({state: 'visible'});
  await candidate.click();
  await page.locator('[data-slot="grove-b"]').waitFor();
  assert.equal(await page.locator('[data-slot="grove-b"]').isEnabled(), true);

  const portal = page.context();
  const responses = await Promise.all([
    offer(portal, origin, 'alternative-first', 'grove-b'),
    offer(portal, origin, 'alternative-second', 'grove-b'),
  ]);
  const results = await Promise.all(responses.map(async response => ({status: response.status(), body: await response.json()})));
  assert.deepEqual(results.map(item => item.status).sort(), [201, 409]);
  const original = results.find(item => item.status === 201).body.ticket;
  const rejected = results.find(item => item.status === 409);
  assert.equal(rejected.body.code, 'full');
  const retry = await portal.request.post(origin + '/api/actions/cancel', {
    headers: {'x-operation': 'release-competition-slot'}, data: {key: original.key, revision: original.revision},
  });
  assert.equal(retry.status(), 201);
  await page.locator('[data-filter]').click();
  await page.locator('[data-slot="grove-b"]:enabled').waitFor();
  return {release: (await retry.json()).ticket.state, status: rejected.status};
}
