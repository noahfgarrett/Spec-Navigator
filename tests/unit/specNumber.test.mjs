import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSpecNumber, specMatchesQuery } from '../../src/specNumber.mjs';

test('formats underscores as spaces', () => assert.equal(formatSpecNumber('26_05_19_00'), '26 05 19 00'));
test('keeps package suffix', () => assert.equal(formatSpecNumber('23_11_13_00 (54321)'), '23 11 13 00 (54321)'));
test('empty input formats to empty string', () => { assert.equal(formatSpecNumber(''), ''); assert.equal(formatSpecNumber(null), ''); });
test('query ignores separators', () => { for (const q of ['26 05 19','26_05_19','26.05.19','260519']) assert.ok(specMatchesQuery('26_05_19_00', q)); });
test('single digit does not match', () => assert.equal(specMatchesQuery('26_05_19_00', '2'), false));
test('non-prefix does not match', () => assert.equal(specMatchesQuery('26_05_19_00', '05 19'), false));
