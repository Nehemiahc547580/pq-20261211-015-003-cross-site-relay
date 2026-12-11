import {findStation, slots, span} from './timetable.js';
import {group, minute, must, quote} from './availability.js';

export function alternatives(tickets, now, input) {
  const role = group(input.role);
  const availableFrom = minute(input.start, '最早可到');
  const availableUntil = minute(input.end, '最迟离开');
  const preferred = input.site === null ? null : findStation(input.site);
  must(input.site === null || preferred, 'missing_station', '找不到优先服务点', 404);
  must(availableFrom < availableUntil, 'invalid_window', '预计到场须早于离开', 422);
  const offered = slots.filter(window => window.start >= availableFrom && window.end <= availableUntil)
    .map(window => ({window, quote: quote(window, tickets, now, role)}));
  const reasons = {role: 0, full: 0, closed: 0};
  const sites = new Map();
  for (const {window, quote} of offered) {
    if (!quote.canBook) {
      reasons[quote.reason]++;
      continue;
    }
    const options = sites.get(window.station) ?? [];
    options.push({id: window.id, starts: window.start, label: span(window)});
    sites.set(window.station, options);
  }
  const result = Array.from(sites, ([id, values]) => ({site: findStation(id),
    first: values[0], more: values.length - 1}));
  result.sort((a, b) => {
    const preferredA = a.site.id === preferred?.id;
    const preferredB = b.site.id === preferred?.id;
    return Number(preferredB) - Number(preferredA) || a.first.starts - b.first.starts || a.site.id.localeCompare(b.site.id);
  });
  return {now, role, from: availableFrom, until: availableUntil, preferred: preferred?.id ?? null,
    matching: offered.length, reasons, result};
}
