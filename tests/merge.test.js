import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alternative, manufacturing } from '../editions/demo.js';
import { rejects, setup } from './scenario.js';

function mergeInput(id, base, local, resolutions = {}) {
  return { id, action: 'merge', data: { base, local, resolutions } };
}

test('merge against an unchanged server reuses the local draft and stays idempotent', context => {
  const { store, create, input } = setup(context);
  create('MERGE-01', manufacturing(20));
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), offerings: manufacturing(20).offerings
    .map(row => row.course === 'LAB-B' ? { ...row, term: 5 } : row) };
  const command = input('MERGE-01', 'merge', { base, local, resolutions: {} });
  const saved = store.execute(command);
  assert.equal(saved.plan.version, 2);
  assert.equal(saved.merged.conflicts.length, 0);
  assert.equal(store.plan('MERGE-01').offerings.find(row => row.course === 'LAB-B').term, 5);
  assert.deepEqual(store.execute(command), { ...saved, replayed: true });
  const records = store.activity('MERGE-01');
  assert.equal(records.events.filter(event => event.action === 'merge').length, 1);
  assert.equal(store.plan('MERGE-01').version, 2);
});

test('unresolved merge conflicts block writes and list every contested field', context => {
  const { store, create, revise } = setup(context);
  create('MERGE-02', manufacturing(20));
  revise('MERGE-02', { ...manufacturing(24), offerings: manufacturing(24).offerings
    .map(row => row.course === 'MATH-B' ? { ...row, term: 4 } : row) });
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), entrants: 26 };
  local.offerings = local.offerings.map(row => row.course === 'MATH-B' ? { ...row, term: 3 } : row);
  const cmd = mergeInput('MERGE-02', base, local);
  rejects(() => store.execute({ ...cmd, version: 2, request: 'MERGE-CONFLICT-1' }),
    'MERGE_CONFLICT', {});
  assert.throws(() => store.execute({ ...cmd, version: 2, request: 'MERGE-CONFLICT-2' }), error => {
    assert.equal(error.code, 'MERGE_CONFLICT');
    assert.deepEqual(error.details.conflicts.map(item => item.id).sort(), ['course:MATH-B', 'entrants']);
    assert.deepEqual(error.details.conflicts.find(item => item.id === 'entrants'),
      { kind: 'entrants', base: 20, local: 26, remote: 24, id: 'entrants', resolved: false });
    return true;
  });
  assert.equal(store.plan('MERGE-02').version, 2);
  assert.equal(store.plan('MERGE-02').entrants, 24);
  assert.deepEqual(store.history('MERGE-02'), []);
});

test('resolving every conflict writes one new version and invalidates remote signatures', context => {
  const { store, create, revise, sign } = setup(context);
  create('MERGE-03', manufacturing(20));
  revise('MERGE-03', manufacturing(24));
  sign('MERGE-03', 'degree');
  assert.equal(store.review('MERGE-03').signatures[0].valid, true);
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), entrants: 26 };
  const data = { base, local, resolutions: { entrants: 'local' } };
  const saved = store.execute({ id: 'MERGE-03', action: 'merge', version: 2, data,
    request: 'MERGE-RESOLVE-1' });
  assert.equal(saved.plan.version, 3);
  assert.equal(store.plan('MERGE-03').entrants, 26);
  assert.equal(saved.merged.conflicts.length, 1);
  const review = store.review('MERGE-03');
  assert.equal(review.signatures[0].valid, false);
  assert.equal(review.signatures[0].recorded.key, 'degree');
});

test('non-overlapping edits merge and force a full re-audit of the merged programme', context => {
  const { store, create, revise, sign } = setup(context);
  create('MERGE-04', manufacturing(20));
  revise('MERGE-04', { ...manufacturing(24), offerings: [...manufacturing(24).offerings,
    { course: 'LAB-C', term: 5 }] });
  sign('MERGE-04', 'degree');
  const before = store.review('MERGE-04');
  assert.equal(before.capacity.passed, true);
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), offerings: manufacturing(20).offerings
    .map(row => row.course === 'LAB-B' ? { ...row, term: 6 } : row) };
  const saved = store.execute({ id: 'MERGE-04', action: 'merge', version: 2,
    data: { base, local, resolutions: {} }, request: 'MERGE-AUTO-1' });
  assert.equal(saved.merged.conflicts.length, 0);
  assert.equal(saved.plan.version, 3);
  const merged = store.plan('MERGE-04');
  assert.equal(merged.entrants, 24);
  assert.equal(merged.offerings.find(row => row.course === 'LAB-B').term, 6);
  assert.equal(merged.offerings.find(row => row.course === 'LAB-C').term, 5);
  const after = store.review('MERGE-04');
  assert.equal(after.signatures[0].valid, false);
  assert.equal(after.capacity.passed, true);
  assert.equal(store.overview('MERGE-04').capacityIssues, 0);
});

test('merged capacity overrun blocks publication until the candidate is adjusted', context => {
  const { store, create, revise, sign } = setup(context);
  create('MERGE-05', manufacturing(20));
  revise('MERGE-05', manufacturing(24));
  sign('MERGE-05', 'capacity');
  assert.equal(store.review('MERGE-05').capacity.passed, true);
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), offerings: [...manufacturing(20).offerings,
    { course: 'LAB-C', term: 4 }] };
  store.execute({ id: 'MERGE-05', action: 'merge', version: 2, request: 'MERGE-OVER-1',
    data: { base, local, resolutions: {} } });
  const merged = store.review('MERGE-05');
  assert.equal(merged.version, 3);
  assert.equal(merged.capacity.passed, false);
  assert.ok(merged.capacity.evidence.some(item => item.pool === 'advanced'));
  assert.equal(merged.signatures[1].valid, false);
  rejects(() => sign('MERGE-05', 'capacity'), 'AUDIT_FAILED', { key: 'capacity' });
  assert.deepEqual(store.history('MERGE-05'), []);
});

test('unknown resolutions and no-op merges are rejected without writing', context => {
  const { store, create, revise } = setup(context);
  create('MERGE-06', manufacturing(20));
  revise('MERGE-06', manufacturing(21));
  const base = { version: 1, ...manufacturing(20) };
  const local = { ...manufacturing(20), entrants: 22 };
  rejects(() => store.execute({ id: 'MERGE-06', action: 'merge', version: 2, request: 'MERGE-BAD-1',
    data: { base, local, resolutions: { entrants: 'remote', offering: 3 } } }), 'UNKNOWN_CONFLICT');
  const unchanged = store.execute({ id: 'MERGE-06', action: 'merge', version: 2, request: 'MERGE-SAME-1',
    data: { base, local: { title: base.title, entrants: base.entrants, offerings: base.offerings },
      resolutions: {} } });
  assert.equal(unchanged.plan.version, 2);
  assert.equal(unchanged.merged.unchanged, true);
  assert.equal(store.plan('MERGE-06').version, 2);
  const removed = { ...manufacturing(20) };
  removed.offerings = removed.offerings.filter(row => row.course !== 'LAB-B');
  const deleted = store.execute({ id: 'MERGE-06', action: 'merge', version: 2, request: 'MERGE-DEL-1',
    data: { base, local: removed, resolutions: {} } });
  assert.equal(deleted.plan.version, 3);
  assert.equal(store.plan('MERGE-06').offerings.some(row => row.course === 'LAB-B'), false);
  revise('MERGE-06', { ...manufacturing(21), offerings: manufacturing(21).offerings
    .filter(row => row.course !== 'LAB-B')
    .map(row => row.course === 'MATH-B' ? { ...row, term: 3 } : row) });
  const editAgainstDelete = { ...manufacturing(20), offerings: manufacturing(20).offerings
    .map(row => row.course === 'LAB-B' ? { ...row, term: 5 }
      : row.course === 'MATH-B' ? { ...row, term: 4 } : row) };
  assert.throws(() => store.execute({ id: 'MERGE-06', action: 'merge', version: 4, request: 'MERGE-CON-1',
    data: { base: { version: 2, ...manufacturing(20) }, local: editAgainstDelete, resolutions: {} } }),
  error => {
    assert.equal(error.code, 'MERGE_CONFLICT');
    assert.deepEqual(error.details.conflicts.map(item => item.id).sort(), ['course:LAB-B', 'course:MATH-B']);
    assert.deepEqual(error.details.conflicts.find(item => item.id === 'course:LAB-B'),
      { kind: 'offering', course: 'LAB-B', base: 4, local: 5, remote: null,
        id: 'course:LAB-B', resolved: false });
    return true;
  });
  const resolved = store.execute({ id: 'MERGE-06', action: 'merge', version: 4, request: 'MERGE-CON-2',
    data: { base: { version: 2, ...manufacturing(20) }, local: editAgainstDelete,
      resolutions: { 'course:LAB-B': 'local', 'course:MATH-B': 'remote' } } });
  assert.equal(resolved.plan.version, 5);
  assert.equal(store.plan('MERGE-06').offerings.find(row => row.course === 'LAB-B').term, 5);
  assert.equal(store.plan('MERGE-06').offerings.find(row => row.course === 'MATH-B').term, 3);
  rejects(() => store.execute({ id: 'MERGE-06', action: 'merge', version: 5, request: 'MERGE-LATE-1',
    data: { base: { version: 9, ...manufacturing(20) }, local: removed, resolutions: {} } }), 'STALE_PLAN');
  rejects(() => store.execute({ id: 'MERGE-06', action: 'merge', version: 5, request: 'MERGE-LOCAL-BAD',
    data: { base, local: { ...removed, extra: 1 }, resolutions: {} } }), 'FIELDS');
});
