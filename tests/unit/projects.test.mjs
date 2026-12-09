import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectId, upsertRecentProject, removeRecentProject, findRecentByPath, formatLastOpened, MAX_RECENT_PROJECTS } from '../../src/projects.mjs';

test('upsert puts newest first and dedupes', () => { const a={projectId:'a',lastOpenedAt:1}, b={projectId:'b',lastOpenedAt:2}; assert.deepEqual(upsertRecentProject([a,b], {...a,lastOpenedAt:3}).map(p=>p.projectId), ['a','b']); });
test('caps at 10', () => assert.equal(upsertRecentProject(Array.from({length:10},(_,i)=>({projectId:String(i)})), {projectId:'new'}).length, 10));
test('remove drops entry', () => assert.deepEqual(removeRecentProject([{projectId:'a'},{projectId:'b'}],'a').map(p=>p.projectId), ['b']));
test('findRecentByPath exact match only', () => assert.equal(findRecentByPath([{projectId:'a',path:'D:\\P\\Specs'}],'D:\\P\\Specs2'), null));
test('findRecentByPath returns the matching entry', () => assert.equal(findRecentByPath([{projectId:'a',path:'D:\\P\\Specs'}],'D:\\P\\Specs').projectId, 'a'));
test('cap constant is 10', () => assert.equal(MAX_RECENT_PROJECTS, 10));
test('upsert does not mutate its input', () => { const list=[{projectId:'a'}]; upsertRecentProject(list, {projectId:'b'}); assert.equal(list.length, 1); });
test('upsert tolerates a non-array list', () => assert.deepEqual(upsertRecentProject(undefined, {projectId:'a'}).map(p=>p.projectId), ['a']));
test('createProjectId returns distinct strings', () => { const a=createProjectId(), b=createProjectId(); assert.equal(typeof a, 'string'); assert.notEqual(a, b); });

const NOW = new Date(2026, 11, 9, 15, 0).getTime();
test('last opened under a minute reads Just now', () => assert.equal(formatLastOpened(NOW - 20000, NOW), 'Just now'));
test('last opened minutes ago', () => assert.equal(formatLastOpened(NOW - 5 * 60000, NOW), '5 min ago'));
test('last opened earlier today reads hours', () => assert.equal(formatLastOpened(NOW - 2 * 3600000, NOW), '2 hr ago'));
test('last opened the previous calendar day reads Yesterday', () => assert.equal(formatLastOpened(new Date(2026, 11, 8, 23, 0).getTime(), NOW), 'Yesterday'));
test('older dates show month and day', () => assert.match(formatLastOpened(new Date(2026, 10, 28, 9, 0).getTime(), NOW), /28/));
test('missing timestamp reads empty', () => assert.equal(formatLastOpened(0, NOW), ''));
