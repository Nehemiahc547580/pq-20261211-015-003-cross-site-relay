import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

function timeField(name, label, value) {
  return el('label', {}, label, el('input', {type: 'time', name, value, required: true}));
}

export function suggestions(host, state, signal, choose) {
  const preferred = el('select', {name: 'site'}, option('', '不限'),
    ...state.sites.map(item => option(item.id, item.name)));
  const occupation = el('select', {name: 'role'}, ...state.roles.map(role => option(role.key, role.name)));
  const detail = el('div', {'aria-live': 'polite'});
  const schema = form(search, el('label', {}, '岗位', occupation), el('label', {}, '优先服务点', preferred),
    timeField('start', '最早可到', hour(state.now)), timeField('end', '最迟离开', '10:00'),
    group(el('button', {type: 'submit', 'data-alternatives': true}, '比较可约班次')));
  host.replaceChildren(panel(h(2, '跨站找可赴时段'), p('按预计到离时间比对可约班次。'), schema), detail);
  let outstanding;
  async function search(form) {
    outstanding?.abort();
    outstanding = new AbortController();
    const scope = AbortSignal.any([signal, outstanding.signal]);
    const params = new URLSearchParams({role: form.get('role'), start: parseHour(form.get('start')),
      end: parseHour(form.get('end'))});
    if (form.get('site')) params.set('site', form.get('site'));
    detail.textContent = '正在比较站点…';
    try {
      const data = await call('alternatives?' + params, {signal: scope});
      if (scope.aborted) return;
      const rows = data.result.map(item => panel(h(3, item.site.name),
        p('首班 ' + item.first.label + (item.more ? ' · 还有 ' + item.more + ' 班' : '')),
        group(button('到该点继续', () => choose(item.site, data),
          {'data-alternative': item.site.id}))));
      const reason = '已有 ' + data.reasons.closed + ' 班开班，' + data.reasons.full +
        ' 班已满，' + data.reasons.role + ' 班与岗位不符。';
      detail.replaceChildren(p('查询时点 ' + hour(data.now)),
        rows.length ? el('div', {}, ...rows) : p('这个时间窗没有可约班次。'), p(reason, {class: 'muted'}));
    } catch (error) {
      if (!scope.aborted) detail.textContent = error.message;
    }
  }
}
