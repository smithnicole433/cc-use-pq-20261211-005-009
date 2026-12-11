import { button, el, get } from './elements.js';

const prefix = 'plan-draft:';
const key = id => prefix + id;

function readOne(id) {
  try {
    const value = localStorage.getItem(key(id));
    const record = value ? JSON.parse(value) : null;
    return record && typeof record.id === 'string' && record.base && record.local ? record : null;
  } catch (error) {
    return null;
  }
}

export function all() {
  const records = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (!name?.startsWith(prefix)) continue;
      const record = readOne(name.slice(prefix.length));
      if (record) records.push(record);
    }
  } catch (error) {
    return records;
  }
  return records.sort((left, right) => left.id.localeCompare(right.id, 'en'));
}

function store(record) {
  try {
    localStorage.setItem(key(record.id), JSON.stringify(record));
  } catch (error) {
    return;
  }
}

export function clear(id) {
  try {
    localStorage.removeItem(key(id));
  } catch (error) {
    return;
  }
}

export function offline(error) {
  return error instanceof TypeError || error.name === 'AbortError'
    || /fetch|network|timeout|load failed|aborted/i.test(error.message ?? '');
}

const state = { handlers: null, cards: new Map(), sheet: null };

function nameOf(course, map) {
  return map.get(course) ? course + ' · ' + map.get(course) : course;
}

function show(value, item) {
  if (value === null || value === undefined) return '不安排';
  if (item.kind === 'offering') return '第 ' + value + ' 学期';
  if (item.kind === 'entrants') return value + ' 人';
  return String(value);
}

function describe(item, map) {
  if (item.kind === 'title') return '方案名称';
  if (item.kind === 'entrants') return '招生人数';
  return '课程「' + nameOf(item.course, map) + '」的开设学期';
}

function signatureOf(record, resolutions) {
  return JSON.stringify({ base: record.base, local: record.local, resolutions });
}

function cardFor(record) {
  const node = el('article', undefined, 'draft-card');
  const server = el('p', '正在读取服务端已确认版本', 'muted');
  server.setAttribute('role', 'status');
  const list = el('ul', undefined, 'records draft-list');
  const status = el('p', '', 'muted');
  status.setAttribute('role', 'status');
  const sync = button('同步草稿', () => run({}));
  const actions = el('div', undefined, 'actions');
  actions.append(sync);
  const conflicts = el('div');
  node.append(el('strong', record.id + ' · 本地待同步草稿'), server,
    el('h3', '本地草稿'), list, status, actions, conflicts);

  const card = { record, node, map: new Map(), server, list, status, sync, conflicts, run };
  renderRecord();
  serverLine();

  function renderRecord() {
    const map = card.map;
    list.replaceChildren(...[...card.record.local.offerings]
      .sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en'))
      .map(row => el('li', nameOf(row.course, map) + ' · 第 ' + row.term + ' 学期')));
  }

  function serverLine(data) {
    const map = card.map;
    if (data) {
      for (const course of data.catalog) map.set(course.id, course.title);
      for (const course of card.record.catalog ?? []) map.set(course.id, course.title);
      server.className = 'muted';
      server.textContent = '服务端已确认候选 v' + data.version + ' · 招生 ' + data.plan.entrants + ' 人';
      renderRecord();
    } else {
      for (const course of card.record.catalog ?? []) map.set(course.id, course.title);
      get('/api/plans/' + card.record.id + '/curriculum').then(serverLine).catch(() => {
        server.className = 'problem';
        server.textContent = '服务端状态暂不可用，草稿仍完整保存在本机';
      });
    }
  }

  async function run(resolutions) {
    sync.disabled = true;
    status.className = 'muted';
    status.textContent = '正在对照起始基线、本地草稿与线上最新版本';
    conflicts.replaceChildren();
    try {
      serverLine(await get('/api/plans/' + card.record.id + '/curriculum'));
      const signature = signatureOf(card.record, resolutions);
      if (card.record.signature !== signature) {
        card.record.signature = signature;
        card.record.rev = (card.record.rev ?? 1) + 1;
        store(card.record);
      }
      const result = await get('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: card.record.id,
          action: 'merge',
          version: 0,
          request: 'D' + card.record.token + String(card.record.rev).padStart(8, '0'),
          data: { base: card.record.base, local: card.record.local, resolutions }
        })
      });
      clear(card.record.id);
      state.cards.delete(card.record.id);
      node.remove();
      if (!state.cards.size && state.sheet) {
        state.sheet.remove();
        state.sheet = null;
      }
      if (state.handlers?.synced) await state.handlers.synced(card.record.id);
      const notes = [result.merged?.unchanged
        ? '服务端候选已包含本地草稿，未新增操作记录'
        : '已归并保存：服务端已确认候选 v' + result.plan.version];
      const audit = result.merged?.audit;
      if (audit && !audit.degree) notes.push('归并后先修审核未通过');
      if (audit && !audit.capacity) notes.push('归并后资源容量核算超额 ' + audit.capacityIssues + ' 项');
      if (result.merged?.signatures?.length) {
        notes.push('原线上 v' + result.merged.remoteVersion + ' 的'
          + result.merged.signatures.map(key => key === 'degree' ? '培养审阅' : '资源审阅').join('、')
          + '签署已失效，须按归并后的候选与生效供给重新审阅确认');
      }
      const notice = el('p', notes.join('。') + '。', 'synced');
      notice.setAttribute('role', 'status');
      document.querySelector('[data-view]').replaceChildren(notice);
    } catch (error) {
      if (error.code === 'MERGE_CONFLICT') {
        adjudicate(error.details.conflicts ?? []);
      } else {
        status.className = 'problem';
        status.textContent = (offline(error) ? '网络仍未恢复，' : '')
          + '同步未完成：' + error.message + '。草稿仍保存在本机，尚未显示为已保存。';
        sync.disabled = false;
      }
    }
  }

  function adjudicate(items) {
    status.className = 'problem';
    status.textContent = '检出 ' + items.length + ' 项冲突，草稿尚未写入服务端。请逐项裁决后再同步。';
    const form = el('div', undefined, 'conflicts');
    const picks = [];
    for (const item of items) {
      const field = el('label', describe(item, card.map));
      const choice = el('select');
      const blank = el('option', '请选择裁决');
      blank.value = '';
      blank.selected = true;
      choice.append(blank);
      for (const [value, title] of [
        ['local', '采用本地草稿：' + show(item.local, item)],
        ['remote', '采用线上版本：' + show(item.remote, item)],
        ['base', '采用起始基线：' + show(item.base, item)],
        ...(item.kind === 'offering' ? [['none', '不安排该课程']] : [])
      ]) {
        const option = el('option', title);
        option.value = value;
        choice.append(option);
      }
      field.append(choice);
      form.append(field, el('p', '起始基线 ' + show(item.base, item) + ' · 本地 '
        + show(item.local, item) + ' · 线上 ' + show(item.remote, item), 'muted'));
      picks.push([item, choice]);
    }
    const apply = button('应用裁决并同步', () => {
      const resolutions = {};
      for (const [item, choice] of picks) {
        resolutions[item.id] = choice.value === 'none' ? null : choice.value;
      }
      conflicts.replaceChildren();
      run(resolutions);
    });
    apply.disabled = true;
    for (const [, choice] of picks) {
      choice.addEventListener('change', () => {
        apply.disabled = picks.some(([, pick]) => !pick.value);
      });
    }
    form.append(apply);
    conflicts.replaceChildren(form);
    sync.disabled = false;
  }

  return card;
}

export function strip(plan, host, handlers) {
  if (handlers) state.handlers = handlers;
  const node = el('div', undefined, 'draft-strip');
  node.setAttribute('role', 'status');
  node.append(el('p', '本机另有尚未同步的草稿，不计入以上服务端版本。', 'muted'));
  const sync = button('同步本地草稿', async () => {
    sync.disabled = true;
    await mount(handlers);
    await syncRecord(plan.id);
  });
  node.append(sync);
  host.append(node);
}

export function mount(handlers) {
  if (handlers) state.handlers = handlers;
  if (!navigator.onLine) return;
  const records = all();
  if (!records.length) {
    state.sheet?.remove();
    state.sheet = null;
    state.cards.clear();
    return;
  }
  if (!state.sheet) {
    state.sheet = el('section', undefined, 'drafts');
    state.sheet.setAttribute('aria-label', '本地待同步草稿');
    document.querySelector('main').append(state.sheet);
  }
  const notice = el('header');
  notice.append(el('h2', '本地待同步草稿'),
    el('p', '以下改动尚未获得服务端确认。刷新或重新打开方案会恢复草稿；同步前不会显示为已保存。', 'muted'));
  const season = state.sheet.querySelector('header');
  if (season) season.replaceWith(notice); else state.sheet.prepend(notice);
  for (const record of records) {
    const card = state.cards.get(record.id);
    if (card) {
      card.record = record;
    } else {
      const created = cardFor(record);
      state.cards.set(record.id, created);
      state.sheet.append(created.node);
    }
  }
  for (const [id, card] of [...state.cards]) {
    if (!records.some(record => record.id === id)) {
      card.node.remove();
      state.cards.delete(id);
    }
  }
}

export function syncRecord(id) {
  const card = state.cards.get(id);
  if (card) return card.run({});
  const found = readOne(id);
  if (!found) return undefined;
  const created = cardFor(found);
  state.cards.set(id, created);
  if (state.sheet) state.sheet.append(created.node);
  return created.run({});
}

