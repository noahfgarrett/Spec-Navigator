import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, diffSnapshots, nextUnseen } from '../../src/changeDetection.mjs';

const e = (n,f,s=1,m=1) => ({specNumber:n, filename:f, size:s, mtime:m, rev:''});
test('first scan flags nothing', () => assert.deepEqual(diffSnapshots(null, buildSnapshot([e('A','a.pdf')])), {updated:[], removed:[]}));
test('new r# file is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','A r1.pdf')]), buildSnapshot([e('A','A r2.pdf')])).updated, ['A']));
test('same name, new mtime is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf',1,1)]), buildSnapshot([e('A','a.pdf',1,2)])).updated, ['A']));
test('new spec number is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([]), buildSnapshot([e('B','b.pdf')])).updated, ['B']));
test('removed spec is reported, not updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf')]), buildSnapshot([])), {updated:[], removed:['A']}));
test('rule-change rescan does not flag', () => assert.deepEqual(nextUnseen(['X'], {updated:['A']}, {flag:false}), ['X']));
test('unseen unions and dedupes', () => assert.deepEqual(nextUnseen(['A'], {updated:['A','B']}, {flag:true}), ['A','B']));

test('same name, new size is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf',1,1)]), buildSnapshot([e('A','a.pdf',2,1)])).updated, ['A']));
test('an unchanged file is not updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf')]), buildSnapshot([e('A','a.pdf')])), {updated:[], removed:[]}));
test('a stored snapshot with malformed entries flags them as updated', () => assert.deepEqual(diffSnapshots({A:null}, buildSnapshot([e('A','a.pdf')])).updated, ['A']));
test('entries without a spec number are skipped', () => assert.deepEqual(Object.keys(buildSnapshot([e('','x.pdf'), null, e('A','a.pdf')])), ['A']));
test('missing size and mtime are stored as 0', () => assert.deepEqual(buildSnapshot([{specNumber:'A', filename:'a.pdf'}]).A, {filename:'a.pdf', size:0, mtime:0, rev:''}));
test('a flagged scan drops removed specs from the unseen set', () => assert.deepEqual(nextUnseen(['A','B'], {updated:['C'], removed:['A']}, {flag:true}), ['B','C']));
test('nextUnseen tolerates a non-array unseen list', () => assert.deepEqual(nextUnseen(undefined, {updated:['A']}, {flag:true}), ['A']));
test('nextUnseen does not mutate its input', () => { const unseen = ['A']; nextUnseen(unseen, {updated:['B']}, {flag:true}); assert.deepEqual(unseen, ['A']); });
