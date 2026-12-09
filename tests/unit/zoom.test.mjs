import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelZoomFactor, clampZoom, stepZoom } from '../../src/zoom.mjs';

test('one mouse notch zooms in about 10%', () => assert.ok(Math.abs(wheelZoomFactor(-100,0) - 1.105) < 0.01));
test('one notch out is the inverse', () => assert.ok(Math.abs(wheelZoomFactor(100,0) * wheelZoomFactor(-100,0) - 1) < 1e-9));
test('line mode scales by 16px per line', () => assert.equal(wheelZoomFactor(-3,1), wheelZoomFactor(-48,0)));
test('clamps', () => { assert.equal(clampZoom(0.1), 0.25); assert.equal(clampZoom(20), 8); });
test('steps to next quarter', () => { assert.equal(stepZoom(1.1,1), 1.25); assert.equal(stepZoom(1.25,1), 1.5); assert.equal(stepZoom(1.1,-1), 1); });
