import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectId, upsertRecentProject, removeRecentProject, findRecentByPath, formatLastOpened, MAX_RECENT_PROJECTS, upsertKnownProject, MAX_KNOWN_PROJECTS, migrateProjectPreferences, normalizeSession } from '../../src/projects.mjs';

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

// I3: the identity registry outlives the 10-entry recents list.
test('known projects keep an entry evicted from recents', () => {
  const recents = Array.from({length:10},(_,i)=>({projectId:String(i),sourceType:'folder',path:`P${i}`}));
  let known = recents.reduce((list, entry) => upsertKnownProject(list, entry), []);
  known = upsertKnownProject(known, {projectId:'new',sourceType:'folder',path:'New'});
  assert.equal(findRecentByPath(known,'P0').projectId, '0');
});
test('known projects store only identity fields', () => assert.deepEqual(upsertKnownProject([], {projectId:'a',sourceType:'zip',path:'A.zip',name:'A',specCount:3}), [{projectId:'a',sourceType:'zip',path:'A.zip'}]));
test('known projects are capped at 200, newest first', () => {
  const list = Array.from({length:200},(_,i)=>({projectId:String(i),sourceType:'folder',path:`P${i}`}));
  const next = upsertKnownProject(list, {projectId:'new',sourceType:'folder',path:'New'});
  assert.equal(next.length, MAX_KNOWN_PROJECTS);
  assert.equal(next[0].projectId, 'new');
  assert.equal(next.some(entry => entry.projectId === '199'), false);
});
test('known projects dedupe by projectId and take the new path', () => assert.deepEqual(upsertKnownProject([{projectId:'a',sourceType:'folder',path:'Old'}], {projectId:'a',sourceType:'folder',path:'Moved'}), [{projectId:'a',sourceType:'folder',path:'Moved'}]));

// I1: per-project session restore, migrated once from the single v1 slot.
test('migration seeds known projects from recents', () => {
  const prefs = migrateProjectPreferences({recentProjects:[{projectId:'a',sourceType:'folder',path:'A',name:'A'}]});
  assert.deepEqual(prefs.knownProjects, [{projectId:'a',sourceType:'folder',path:'A'}]);
});
test('migration moves the single viewer slot to the last project', () => {
  const prefs = migrateProjectPreferences({recentProjects:[{projectId:'b',path:'B'},{projectId:'a',path:'A'}], viewer:{pdfPath:'B/x.pdf',page:4,scale:1.5,sidebarWidth:300}});
  assert.deepEqual(prefs.sessions, {b:{pdfPath:'B/x.pdf',page:4,scale:1.5}});
  assert.deepEqual(prefs.viewer, {sidebarWidth:300});
});
test('migration without recents keeps the slot pending for the first project that has the file', () => {
  const prefs = migrateProjectPreferences({viewer:{pdfPath:'Demo/x.pdf',page:2,zoom:1}});
  assert.deepEqual(prefs.pendingSession, {pdfPath:'Demo/x.pdf',page:2});
  assert.deepEqual(prefs.viewer, {});
});
test('migration runs once: an already migrated record is unchanged', () => {
  const migrated = migrateProjectPreferences({recentProjects:[{projectId:'a',path:'A'}], viewer:{pdfPath:'A/x.pdf',page:1}});
  assert.deepEqual(migrateProjectPreferences(migrated), migrated);
});
test('migration keeps an existing per-project session', () => {
  const prefs = migrateProjectPreferences({recentProjects:[{projectId:'a',path:'A'}], sessions:{a:{pdfPath:'A/new.pdf',page:7}}, viewer:{pdfPath:'A/old.pdf',page:1}});
  assert.deepEqual(prefs.sessions.a, {pdfPath:'A/new.pdf',page:7});
});
test('normalizeSession rejects a missing path and cleans page and scale', () => {
  assert.equal(normalizeSession({page:3}), null);
  assert.deepEqual(normalizeSession({pdfPath:'a.pdf',page:-2,scale:'page-fit'}), {pdfPath:'a.pdf',page:0,scale:'page-fit'});
  assert.deepEqual(normalizeSession({pdfPath:'a.pdf',page:2.5,scale:Number.NaN}), {pdfPath:'a.pdf',page:0});
});
