import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {visits} from '../ledger/session.js';
import {portal} from '../ledger/http.js';
import {trace, waterfall, phases, stability, standard} from './trace.js';
import {walk} from './journey.js';
import {walkRelay} from './relay-journey.js';
import {budget} from './budget.js';

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const budgetInfo = budget(manifest);
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});

async function launch(variant, walkPage) {
  const model = visits(':memory:');
  const service = portal(model, resolve('dist', variant));
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const context = await browser.newContext({viewport: standard.viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  try {
    const origin = 'http://127.0.0.1:' + service.address().port;
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const logger = await trace(context, page, origin);
    const happened = await walkPage(page, logger, origin);
    assert.deepEqual(errors, []);
    return {context, page, service, model, origin, happened, errors};
  } catch (error) {
    await context.close();
    await new Promise((resolveClose, rejectClose) => service.close(error => error ? rejectClose(error) : resolveClose()));
    model.close();
    throw error;
  }
}

async function visit(variant) {
  const run = await launch(variant, walk);
  try {
    const {happened} = run;
    const buckets = phases(happened.requests);
    assert.deepEqual(run.errors, []);
    for (const category of ['capacity', 'ticket', 'queue', 'history']) assert.equal(buckets.entry[category], undefined);
    assert.ok(happened.requests.filter(row => row.phase === 'choice' && row.category === 'capacity')
      .every(row => row.path === '/api/slots/grove'));
    assert.ok(happened.requests.find(row => row.phase === 'history' && row.category === 'history' && row.status === 200));
    assert.equal(happened.end.display.viewport, happened.end.display.content);
    const layout = stability(happened.end.display.layout);
    assert.ok(layout <= .1);
    if (variant === 'split') {
      for (const [feature, phase] of [['calendar', 'alternatives'], ['suggestions', 'alternatives'], ['ticket', 'booking'], ['staff', 'shift'],
        ['report', 'summary'], ['history', 'history']]) {
        const content = manifest.split.find(item => item.sources.includes('web/' + feature + '.js'));
        assert.ok(content?.url.startsWith('chunks/'));
        assert.ok(happened.requests.some(row => row.path === '/' + content.url && row.phase === phase), feature);
      }
    }
    return {outcome: happened.result, buckets, layout, initial: happened.initial,
      runtime: happened.end.values, waterfall: waterfall(happened.requests)};
  } finally {
    await run.context.close();
    await new Promise((resolveClose, rejectClose) => run.service.close(error => error ? rejectClose(error) : resolveClose()));
    run.model.close();
  }
}

async function visitRelay(variant) {
  const run = await launch(variant, walkRelay);
  try {
    const {happened} = run;
    const buckets = phases(happened.requests);
    assert.deepEqual(run.errors, []);
    // 访客查票与排定接力段期间，绝不请求现场队列或班次小结接口。
    const visitor = happened.requests.filter(row => row.phase === 'visitor');
    const leaked = visitor.filter(row => row.path.startsWith('/api/desk/') || row.path.startsWith('/api/report/'));
    assert.deepEqual(leaked.map(row => row.path), []);
    assert.ok(visitor.some(row => row.path.startsWith('/api/ticket/')), '查票应读取预约卡');
    assert.ok(visitor.some(row => row.path.startsWith('/api/slots/')), '排接力应读取班次');
    assert.ok(visitor.some(row => row.path === '/api/actions/relay' || row.path === '/api/actions/relaymove'),
      '排定接力应提交接力动作');
    // 标准移动视口下无横向滚动，累计布局偏移不超过 0.1。
    assert.equal(happened.end.display.viewport, 388);
    assert.equal(happened.end.display.viewport, happened.end.display.content);
    const layout = stability(happened.end.display.layout);
    assert.ok(layout <= .1, 'CLS=' + layout);
    if (variant === 'split') {
      const chunk = manifest.split.find(item => item.sources.includes('web/relay.js'));
      assert.ok(chunk?.url.startsWith('chunks/'));
      assert.ok(happened.requests.some(row => row.path === '/' + chunk.url), '接力界面应按需加载');
    }
    return {outcome: happened.result, buckets, layout, initial: happened.initial,
      runtime: happened.end.values, waterfall: waterfall(happened.requests),
      visitor: phases(visitor)};
  } finally {
    await run.context.close();
    await new Promise((resolveClose, rejectClose) => run.service.close(error => error ? rejectClose(error) : resolveClose()));
    run.model.close();
  }
}

try {
  const single = await visit('single');
  const split = await visit('split');
  assert.deepEqual(split.outcome, single.outcome);
  assert.ok(split.buckets.entry.script.wire < single.buckets.entry.script.wire * .7);
  assert.ok(budgetInfo.split.bytes < budgetInfo.single.bytes * .7);
  assert.ok(budgetInfo.split.bytes <= 10500, '拆包首屏脚本不得高于 10,500 字节');

  const relaySingle = await visitRelay('single');
  const relaySplit = await visitRelay('split');
  assert.deepEqual(relaySplit.outcome, relaySingle.outcome);
  assert.ok(relaySplit.buckets.entry.script.wire < relaySingle.buckets.entry.script.wire * .7);
  assert.ok(relaySplit.buckets.entry.script.wire <= 10500 + 500,
    '限速实测首屏脚本传输应贴近构建字节上限');

  const output = {
    chromium: browser.version(), standard,
    budget: {single: budgetInfo.single, split: budgetInfo.split, startupLimit: budgetInfo.startupLimit},
    single, split, relaySingle, relaySplit,
  };
  if (process.env.VISIT_REPORT) {
    const where = resolve(process.env.VISIT_REPORT);
    await mkdir(where, {recursive: true});
    await writeFile(resolve(where, 'traffic.json'), JSON.stringify(output, null, 2) + '\n');
  }
  const brief = ({waterfall, ...body}) => ({...body, count: waterfall.length});
  console.log(JSON.stringify({
    chromium: output.chromium, standard, budget: output.budget,
    single: brief(single), split: brief(split),
    relaySingle: brief(relaySingle), relaySplit: brief(relaySplit),
  }, null, 2));
} finally {
  await browser.close();
}
