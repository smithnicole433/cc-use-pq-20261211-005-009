import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { manufacturing, seed } from '../editions/demo.js';
import { build } from './build.js';
import { browserProcess, handset, sample } from './device.js';

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

async function moveCourse(page, course, term) {
  const rows = page.locator('.term-row');
  for (let index = 0; index < await rows.count(); index++) {
    const row = rows.nth(index);
    if (await row.locator('select[name=course]').inputValue() === course) {
      await row.locator('input[name=term]').fill(String(term));
      return;
    }
  }
  throw new Error('未找到课程 ' + course);
}

async function addCourse(page, course, term) {
  await page.getByRole('button', { name: '添加课程' }).click();
  const row = page.locator('.term-row').last();
  await row.locator('select[name=course]').selectOption(course);
  await row.locator('input[name=term]').fill(String(term));
}

async function openPlan(page) {
  await page.getByRole('button', { name: 'PILOT-01' }).click();
  await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
}

async function publish(page, note) {
  await page.getByLabel('发布说明').fill(note);
  await page.getByRole('button', { name: '发布版本' }).click();
}

function requested(profile, path) {
  return profile.resources.some(entry => entry.path === path);
}

async function scenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 47);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    const initial = await sample(page, 'directory-ready');
    assert.equal(initial.scripts.requests, 1);
    assert.equal(initial.data.requests, 1);
    assert.ok(requested(initial, '/api/plans'));
    assert.ok(initial.data.body < 1900);

    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    const overview = await sample(page, 'plan-open');
    assert.equal(overview.scripts.requests, 1);
    assert.equal(overview.data.requests, 2);
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    const curriculum = await sample(page, 'curriculum-open');
    assert.ok(requested(curriculum, '/api/plans/PILOT-01/curriculum'));
    assert.ok(!requested(curriculum, '/api/plans/PILOT-01/allocation'));
    if (mode === 'split') {
      assert.ok(curriculum.resources.some(item => /\/curriculum-.*\.js$/.test(item.path)));
      assert.ok(!curriculum.resources.some(item => /\/(allocation|review|history)-.*\.js$/.test(item.path)));
    }

    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('35');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v3 · 35 人').waitFor();
    await openTab(page, '资源占用');
    await page.getByText('存在资源超额').waitFor();
    await page.getByLabel('核对学期').selectOption('4');
    await page.getByText(/综合实验室 .*剩余 -4h/).waitFor();
    const over = await sample(page, 'capacity-failed');

    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('25');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v4 · 25 人').waitFor();
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准核定培养容量');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 25 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '读取候选操作' }).click();
    await page.getByText(/候选 v5.*发布版 2/).waitFor();
    const final = await sample(page, 'edition-comparison');
    assert.ok(requested(final, '/api/plans/PILOT-01/compare'));
    assert.ok(requested(final, '/api/plans/PILOT-01/editions/1'));
    assert.ok(!requested(final, '/api/portfolio'));
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText('· 已用 16h · 保留 10h · 余量 4h', { exact: false }).waitFor();
    const supply = await sample(page, 'supply-summary');
    assert.ok(!requested(supply, '/api/portfolio/pool'));
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    await page.getByText(/智能制造实验 · 2 个班 · 16h · PILOT-01 25 人/).waitFor();
    const pool = await sample(page, 'supply-attribution');
    assert.ok(requested(pool, '/api/portfolio/pool'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    return { profile: [initial, overview, curriculum, over, final, supply, pool], editions: store.history('PILOT-01'),
      difference: store.difference('PILOT-01', 1, 2), frozen: store.edition('PILOT-01', 1) };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

async function mergeScenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 5);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const remote = (path, body) => fetch(origin + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const { page, context } = await handset(browser, origin);
  const errors = [];
  let sequence = 0;
  page.on('pageerror', error => errors.push(error.message));
  async function office(id, action, data) {
    const version = store.plan(id).version;
    return (await remote('/api/actions', { id, action, version, data, request: 'OFFICE-' + (++sequence) })).json();
  }
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();

    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('26');
    await moveCourse(page, 'MATH-B', 4);
    await moveCourse(page, 'LAB-B', 5);
    await context.setOffline(true);
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('本地待同步草稿', { exact: false }).first().waitFor();
    await context.setOffline(false);
    const offlineDraft = await page.evaluate(() => JSON.parse(localStorage.getItem('plan-draft:PILOT-01')));
    assert.equal(offlineDraft.local.entrants, 26);
    assert.equal(offlineDraft.local.offerings.find(row => row.course === 'MATH-B').term, 4);

    await context.route('**/api/**', route => route.abort());
    await page.reload();
    await page.locator('.drafts').getByText('PILOT-01 · 本地待同步草稿').waitFor();
    await page.getByText('服务端状态暂不可用', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('plan-draft:PILOT-01')).local.entrants), 26);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await context.unroute('**/api/**');

    await page.reload();
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    await page.locator('.drafts').getByText('PILOT-01 · 本地待同步草稿').waitFor();
    await page.getByRole('button', { name: 'PILOT-01' }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await page.getByText('本机另有尚未同步的草稿', { exact: false }).waitFor();
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('plan-draft:PILOT-01')));
    assert.deepEqual(restored.local, offlineDraft.local);

    const raised = await office('PILOT-01', 'revise', {
      title: '智能制造试点', entrants: 24,
      offerings: manufacturing(24).offerings.map(row =>
        row.course === 'MATH-B' ? { ...row, term: 3 } : row)
    });
    assert.equal(raised.plan.version, 3);
    const review = store.review('PILOT-01');
    for (const key of ['degree', 'capacity']) {
      await office('PILOT-01', 'sign', { key, note: '线上中间版审阅', fingerprint: review.fingerprint });
    }

    await page.getByRole('button', { name: '同步本地草稿' }).click();
    await page.getByText('检出 2 项冲突', { exact: false }).waitFor();
    const fields = await page.locator('.conflicts label').allInnerTexts();
    assert.equal(fields.length, 2);
    assert.match(fields.join('\n'), /招生人数/);
    assert.match(fields.join('\n'), /概率与统计/);
    assert.match(await page.locator('.conflicts').innerText(), /起始基线 20 人 · 本地 26 人 · 线上 24 人/);
    assert.match(await page.locator('.conflicts').innerText(), /起始基线 第 2 学期 · 本地 第 4 学期 · 线上 第 3 学期/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(store.plan('PILOT-01').version, 3);
    assert.equal(store.plan('PILOT-01').entrants, 24);

    const choices = page.locator('.conflicts select');
    await choices.nth(0).selectOption('local');
    await choices.nth(1).selectOption('base');
    await page.getByRole('button', { name: '应用裁决并同步' }).click();
    await page.getByText('已归并保存：服务端已确认候选 v4', { exact: false }).waitFor();
    await page.getByText('签署已失效', { exact: false }).waitFor();
    const conflictView = await sample(page, 'conflict-adjudicated');
    assert.ok(conflictView.cls <= 0.05);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const merged = store.plan('PILOT-01');
    assert.equal(merged.entrants, 26);
    assert.equal(merged.offerings.find(row => row.course === 'MATH-B').term, 2);
    assert.equal(merged.offerings.find(row => row.course === 'LAB-B').term, 5);
    assert.ok(store.review('PILOT-01').signatures.every(item => !item.valid));
    assert.equal(store.review('PILOT-01').capacity.passed, true);
    assert.equal(await page.evaluate(() => localStorage.getItem('plan-draft:PILOT-01')), null);

    await openPlan(page);
    await openTab(page, '签署发布');
    await page.getByText('签署依据已变化，需重新确认', { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: '发布版本' }).count(), 0);

    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await addCourse(page, 'LAB-C', 5);
    await context.setOffline(true);
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('本地待同步草稿', { exact: false }).first().waitFor();
    await context.setOffline(false);
    await page.reload();
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    await page.locator('.drafts').getByRole('button', { name: '同步草稿', exact: true }).click();
    await page.getByText('已归并保存：服务端已确认候选 v5', { exact: false }).waitFor();
    await page.getByText('资源容量核算超额', { exact: false }).waitFor();
    assert.equal(store.review('PILOT-01').capacity.passed, false);
    assert.ok(store.review('PILOT-01').capacity.evidence.some(item => item.pool === 'advanced'));
    assert.deepEqual(store.history('PILOT-01').length, 1);

    await openPlan(page);
    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await moveCourse(page, 'LAB-C', 6);
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v6 · 26 人').waitFor();
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await publish(page, '按归并后的候选重新核定容量');
    await page.getByText('已发布版本 2', { exact: true }).waitFor();
    const final = await sample(page, 'merged-publication');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(final.cls <= 0.05);
    assert.deepEqual(errors, []);
    return { profile: final, editions: store.history('PILOT-01'), frozen: store.edition('PILOT-01', 2) };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

await build();
const browser = await browserProcess();
try {
  const split = await scenario(browser, 'split');
  const single = await scenario(browser, 'single');
  assert.ok(split.profile[0].scripts.body <= 9500);
  assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body);
  assert.deepEqual(split.editions, single.editions);
  assert.deepEqual(split.difference, single.difference);
  assert.deepEqual(split.frozen, single.frozen);
  const jointSplit = await mergeScenario(browser, 'split');
  const jointSingle = await mergeScenario(browser, 'single');
  assert.deepEqual(jointSplit.editions, jointSingle.editions);
  assert.deepEqual(jointSplit.frozen, jointSingle.frozen);
  assert.equal(jointSplit.frozen.plan.entrants, 26);
  assert.equal(jointSplit.frozen.plan.signatures.degree.fingerprint, jointSplit.frozen.audit.fingerprint);
  assert.equal(jointSplit.frozen.plan.signatures.capacity.fingerprint, jointSplit.frozen.audit.fingerprint);
  assert.equal(jointSplit.frozen.audit.capacity.passed, true);
  console.log(JSON.stringify({
    chromium: browser.version(),
    sameOutcomes: true,
    editions: split.editions,
    mergedEditions: jointSplit.editions,
    profile: { split: split.profile, single: single.profile }
  }, null, 2));
} finally {
  await browser.close();
}
