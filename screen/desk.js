import { button, el, get } from './elements.js';

const directory = document.querySelector('[data-plans]');
const directoryStatus = document.querySelector('[data-directory-status]');
const next = document.querySelector('[data-next]');
const first = document.querySelector('[data-first]');
const selection = document.querySelector('[data-selection]');
const view = document.querySelector('[data-view]');
let turnId = 0;
let current;
let page;
let pending;
let drafts;

const panels = {
  curriculum: ['培养安排', () => import('./views/curriculum.js')],
  allocation: ['资源占用', () => import('./views/allocation.js')],
  review: ['签署发布', () => import('./views/review.js')],
  editions: ['发布历史', () => import('./views/history.js')]
};
const prefix = 'plan-draft:';

function draftKeys() {
  return Object.keys(localStorage).filter(name => name.startsWith(prefix));
}

const handlers = () => ({ synced: async id => {
  await loadDirectory();
  if (current?.id === id) await selectPlan(id);
} });

function stash(id, draft, catalog) {
  const sig = program => JSON.stringify([program.title, program.entrants,
    program.offerings.map(row => row.course + row.term).sort()]);
  const record = JSON.parse(localStorage.getItem(prefix + id) ?? 'null') ?? {
    id, base: draft.base, token: crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase(), rev: 1 };
  record.local = draft.local;
  record.catalog = catalog.map(course => ({ id: course.id, title: course.title }));
  record.stamp = Date.now();
  if (sig(record.local) === sig(record.base)) localStorage.removeItem(prefix + id);
  else localStorage.setItem(prefix + id, JSON.stringify(record));
}

function draftApi() {
  return drafts ??= import('./draft.js').catch(error => {
    drafts = undefined;
    throw error;
  });
}

async function refreshDrafts() {
  if (!draftKeys().length || !navigator.onLine) return;
  try {
    await (await draftApi()).mount(handlers());
  } catch (error) {
    directoryStatus.textContent = '草稿已存本机，面板稍后重试';
  }
}

async function loadDirectory(after = '') {
  const turn = ++turnId;
  next.disabled = true;
  try {
    const data = await get('/api/plans?' + new URLSearchParams({ after }));
    if (turn !== turnId) return;
    page = data;
    directoryStatus.textContent = data.plans.length
      ? '本页 ' + data.plans.length + ' 个方案' : '没有更多候选';
    directory.replaceChildren(...data.plans.map(plan => {
      const item = el('li');
      const link = button(plan.id, () => selectPlan(plan.id, true));
      link.dataset.plan = plan.id;
      link.append(el('small', plan.title + ' · ' + (plan.edition ? '发布版 ' + plan.edition : '候选')));
      item.append(link);
      return item;
    }));
    for (const name of draftKeys()) {
      directory.querySelector('[data-plan="' + name.slice(prefix.length) + '"] small')
        ?.append(' · 本地待同步草稿');
    }
    markSelection();
    next.hidden = !data.next;
    first.hidden = !after;
    await refreshDrafts();
  } catch (error) {
    if (turn === turnId) {
      directoryStatus.textContent = error.message;
      await refreshDrafts();
    }
  } finally {
    if (turn === turnId) next.disabled = false;
  }
}

function markSelection() {
  for (const item of directory.querySelectorAll('button')) {
    item.setAttribute('aria-current', String(item.dataset.plan === current?.id));
  }
}

function state(message, error = false) {
  view.replaceChildren(el('p', message, error ? 'problem' : 'muted'));
}

function renderOverview(plan) {
  const title = el('h2', plan.id + ' · ' + plan.title);
  title.tabIndex = -1;
  const notices = el('div', undefined, 'facts');
  notices.append(
    el('span', '当前候选 v' + plan.version + ' · ' + plan.entrants + ' 人', 'fact'),
    el('span', plan.degreePassed ? '培养条件满足' : '培养问题 ' + plan.degreeIssues + ' 项', 'fact'),
    el('span', plan.capacityPassed ? '资源条件满足' : '资源超额 ' + plan.capacityIssues + ' 项', 'fact'));
  const tabs = el('nav', undefined, 'tabs');
  tabs.setAttribute('aria-label', '方案详情');
  for (const key of Object.keys(panels)) {
    const tab = button(panels[key][0], () => openPanel(key, plan, tab, tabs));
    tab.setAttribute('aria-pressed', 'false');
    tabs.append(tab);
  }
  selection.replaceChildren(title, el('p', '基础 ' + plan.foundationCredits + ' 学分 · 实践 '
    + plan.practiceCredits + ' 学分', 'muted'), notices, tabs);
  return title;
}

async function selectPlan(id, focus = false) {
  const turn = ++turnId;
  current = undefined;
  selection.replaceChildren();
  state('正在读取 ' + id);
  try {
    const plan = await get('/api/plans/' + id);
    if (turn !== turnId) return;
    current = plan;
    const title = renderOverview(plan);
    if (draftKeys().includes(prefix + plan.id)) await (await draftApi()).strip(plan, selection, handlers());
    view.replaceChildren();
    markSelection();
    if (focus) title.focus({ preventScroll: true });
  } catch (error) {
    if (turn === turnId) state(error.message, true);
  }
}

async function submit(turn, record) {
  const signature = JSON.stringify(record);
  const code = pending?.signature === signature
    ? pending.code : 'WEB-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase();
  pending = { code, signature };
  try {
    const result = await get('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: record.id, action: record.action, version: record.version,
        data: record.data, request: code })
    });
    if (pending?.code === code) pending = undefined;
    if (turn === turnId) {
      await selectPlan(record.id);
      if (current?.id === record.id && turnId === turn + 1) state(result.published
        ? '已发布版本 ' + result.published : '已保存');
    }
    await loadDirectory();
    return result;
  } catch (error) {
    if (record.draft) {
      stash(record.id, record.draft, record.catalog);
      await refreshDrafts();
      throw Object.assign(error, { local: true });
    }
    if (pending?.code === code) pending = undefined;
    throw error;
  }
}

async function openPanel(key, plan, selected, tabs) {
  const turn = ++turnId;
  for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab === selected));
  state('正在读取' + panels[key][0]);
  try {
    const panel = await panels[key][1]();
    if (turn !== turnId) return;
    const path = '/api/plans/' + plan.id + '/';
    const result = await panel.render({
      get: path => get(path.startsWith('/') ? path : '/api/plans/' + plan.id + '/' + path),
      submit: (action, data, version, extra) => submit(turn, { action, data, version, id: plan.id, ...extra }),
      active: () => turn === turnId
    });
    if (turn === turnId) view.replaceChildren(result);
  } catch (error) {
    if (turn === turnId) state(error.message, true);
  }
}

function fresh(message) {
  const turn = ++turnId;
  current = undefined;
  markSelection();
  selection.replaceChildren();
  state(message);
  return turn;
}

document.querySelector('[data-new]').addEventListener('click', async () => {
  const turn = fresh('正在打开新建');
  try {
    const panel = await import('./views/curriculum.js');
    if (turn !== turnId) return;
    const catalog = await get('/api/catalog');
    if (turn === turnId) view.replaceChildren(panel.registration(catalog, (id, data) =>
      submit(turn, { action: 'create', data, version: 0, id })));
  } catch (error) {
    if (turn === turnId) state(error.message, true);
  }
});
document.querySelector('[data-supply]').addEventListener('click', async () => {
  const turn = fresh('正在读取生效供给');
  try {
    const panel = await import('./views/supply.js');
    if (turn !== turnId) return;
    const content = await panel.render({ get, active: () => turn === turnId });
    if (turn === turnId) view.replaceChildren(content);
  } catch (error) {
    if (turn === turnId) state(error.message, true);
  }
});
next.addEventListener('click', () => loadDirectory(page.next));
first.addEventListener('click', () => loadDirectory());

window.addEventListener('online', async () => {
  if (!draftKeys().length) return;
  try {
    const api = await draftApi();
    await api.mount(handlers());
  } catch (error) {
    directoryStatus.textContent = '网络已恢复，请刷新后同步草稿';
  }
});

loadDirectory();
