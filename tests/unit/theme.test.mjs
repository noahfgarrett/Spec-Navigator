import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateTheme, resolveTheme } from '../../src/theme.mjs';

test('first run on v2 forces dark', () => assert.deepEqual(migrateTheme({theme:'light'}), {theme:'dark', themeMigratedV2:true}));
test('migration runs once', () => assert.equal(migrateTheme({theme:'light', themeMigratedV2:true}).theme, 'light'));
test('migration does not mutate its input', () => { const prefs = {theme:'light'}; migrateTheme(prefs); assert.deepEqual(prefs, {theme:'light'}); });
test('system resolves from OS', () => { assert.equal(resolveTheme('system', true), 'dark'); assert.equal(resolveTheme('system', false), 'light'); });
test('explicit choice wins', () => assert.equal(resolveTheme('light', true), 'light'));
