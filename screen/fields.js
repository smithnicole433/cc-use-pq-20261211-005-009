import { el } from './elements.js';

export function listing(data) {
  const list = el('ul', undefined, 'records');
  for (const item of data) list.append(el('li', item));
  return list;
}

export function chooser(name, choices, current) {
  const select = el('select');
  select.name = name;
  for (const [value, title] of choices) {
    const option = el('option', title);
    option.value = value;
    select.append(option);
  }
  if (current !== undefined) select.value = current;
  select.required = true;
  return select;
}

export function labeled(text, input) {
  const label = el('label', text);
  label.append(input);
  return label;
}

export function input(name, type, value = '') {
  const control = el('input');
  control.type = type;
  control.name = name;
  control.value = value;
  control.required = true;
  return control;
}

export function form(title, controls, act) {
  const form = el('form');
  const submit = el('button', title);
  submit.type = 'submit';
  const status = el('output');
  form.append(...controls, submit, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    status.className = '';
    status.textContent = '正在提交';
    try {
      await act(new FormData(form));
      status.textContent = '已保存';
    } catch (error) {
      if (error.local) {
        status.className = 'synced';
        status.textContent = error.offline
          ? '本地待同步草稿：网络中断，改动已保存在本机，恢复后可同步。'
          : '本地待同步草稿：服务端未确认，正在本机保留。';
      } else {
        status.className = 'problem';
        status.textContent = error.message;
      }
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}
