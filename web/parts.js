export function el(tag, properties, ...children) {
  const item = document.createElement(tag);
  for (const [key, value] of Object.entries(properties)) {
    if (value !== false && value !== undefined) item.setAttribute(key, value === true ? '' : value);
  }
  item.append(...children);
  return item;
}

export const p = (line, props = {}) => el('p', props, line);
export const group = (...children) => el('div', {class: 'buttons'}, ...children);
export const panel = (...children) => el('div', {class: 'panel'}, ...children);
export const h = (level, value, attrs = {}) => el('h' + level, attrs, value);

export function button(caption, handler, attrs) {
  const item = el('button', {type: 'button', ...attrs}, caption);
  item.addEventListener('click', handler);
  return item;
}

export function form(handler, ...items) {
  const target = el('form', {}, ...items);
  target.addEventListener('submit', async event => {
    event.preventDefault();
    const control = target.querySelector('[type="submit"]');
    control.disabled = true;
    try {
      await handler(new FormData(target));
    } finally {
      control.disabled = false;
    }
  });
  return target;
}

export function hour(total) {
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}

export function parseHour(value) {
  if (!value) return '';
  const [hour, minute] = value.split(':').map(Number);
  return String(hour * 60 + minute);
}

export function option(id, title) {
  return el('option', {value: id}, title);
}
