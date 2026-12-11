import {call} from './api.js';
import {button, el, form, group, h, hour, p, panel, parseHour} from './parts.js';

function totals(window) {
  const number = window.booked + window.queued + window.called + window.served;
  return p('占用 ' + number + ' / ' + window.capacity + ' · ' + (window.isOpen ? '余 ' + window.available : '已开班'),
    {class: 'muted'});
}

function description(window) {
  return p('未签到 ' + window.booked + ' · 等候 ' + window.queued +
    ' · 办理中 ' + window.called + ' · 办结 ' + window.served);
}

function changes(data) {
  const counters = el('dl', {});
  for (const item of data.tally) counters.append(el('dt', {}, item.label), el('dd', {}, String(item.count)));
  const rows = el('ol', {class: 'timeline'});
  for (const item of data.events) {
    const reference = item.number ? ' · ' + item.number + ' 号' : '';
    rows.append(el('li', {}, p(hour(item.at) + ' · ' + item.label + reference)));
  }
  return [counters, rows.children.length ? rows : p('这段时间没有办理记录。')];
}

export async function report(host, site, signal) {
  const records = el('div', {'aria-live': 'polite'});
  const detail = el('div', {'aria-live': 'polite'});
  let selected;
  let from;
  let through;
  host.replaceChildren(h(2, site.name + ' · 班次小结'), records, detail);

  async function reload() {
    const result = await call('report/' + site.id, {signal});
    if (signal.aborted) return;
    records.replaceChildren(p('统计时点 ' + hour(result.now)),
      ...result.slots.map(item => panel(h(3, item.label), totals(item), description(item),
        p('取消 ' + item.cancelled + ' · 过期 ' + item.expired, {class: 'muted'}),
        group(button('只查此班记录', () => choose(item, result.now), {'data-report-slot': item.id})))));
  }

  function choose(item, now) {
    selected?.abort();
    const controller = new AbortController();
    selected = controller;
    const scope = AbortSignal.any([signal, controller.signal]);
    from = el('input', {type: 'time', name: 'from'});
    through = el('input', {type: 'time', name: 'through', max: hour(now)});
    const progress = el('div', {});
    const filters = form(values => render(values, scope),
      el('label', {}, '从办理时间', from),
      el('label', {}, '至办理时间', through),
      group(el('button', {type: 'submit'}, '查看办理动作')));
    async function render(values, requestSignal) {
      progress.textContent = '正在读取班次记录…';
      const query = new URLSearchParams();
      for (const name of ['from', 'through']) {
        const value = parseHour(values.get(name));
        if (value) query.set(name, value);
      }
      try {
        const key = 'report/' + site.id + '/' + item.id;
        const data = await call(key + '?' + query, {signal: requestSignal});
        if (requestSignal.aborted) return;
        progress.replaceChildren(p(hour(data.from) + ' 至 ' + hour(data.through) + ' · ' + data.total + ' 项'),
          ...changes(data),
          group(el('a', {href: '/api/' + key + '.txt?' + query, download: true}, '下载本班小结')));
      } catch (error) {
        if (!requestSignal.aborted) progress.textContent = error.message;
      }
    }
    detail.replaceChildren(panel(h(3, item.label, {'data-reporting': item.id}), filters, progress));
    render(new FormData(filters), scope);
  }

  await reload();
}
