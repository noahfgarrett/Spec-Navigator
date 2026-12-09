import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelZoomFactor, clampZoom, stepZoom, wheelZoomGesture, roundViewerScale } from '../../src/zoom.mjs';

test('one mouse notch zooms in about 10%', () => assert.ok(Math.abs(wheelZoomFactor(-100,0) - 1.105) < 0.01));
test('one notch out is the inverse', () => assert.ok(Math.abs(wheelZoomFactor(100,0) * wheelZoomFactor(-100,0) - 1) < 1e-9));
test('line mode scales by 16px per line', () => assert.equal(wheelZoomFactor(-3,1), wheelZoomFactor(-48,0)));
test('clamps', () => { assert.equal(clampZoom(0.1), 0.25); assert.equal(clampZoom(20), 8); });
test('steps to next quarter', () => { assert.equal(stepZoom(1.1,1), 1.25); assert.equal(stepZoom(1.25,1), 1.5); assert.equal(stepZoom(1.1,-1), 1); });

// I5: a wheel/pinch gesture keeps an unrounded target; pdf.js rounds every applied scale to 0.01.
// One frame per event: the host applies the rounded target when it differs from its scale.
function simulateWheel(deltas, start = 1) {
  let host = start;
  let gesture = null;
  for (const deltaY of deltas) {
    gesture = wheelZoomGesture(gesture, host, wheelZoomFactor(deltaY, 0));
    if (roundViewerScale(gesture.target) !== roundViewerScale(host)) host = roundViewerScale(gesture.target);
    gesture = { ...gesture, applied: host };
  }
  return host;
}
test('one notch in then out returns to the start within 1%', () => assert.ok(Math.abs(simulateWheel([-100, 100]) - 1) <= 0.01));
test('in then out from an odd scale returns within 1%', () => assert.ok(Math.abs(simulateWheel([-100, -100, 100, 100], 1.37) - 1.37) <= 0.0137));
test('many tiny pinch deltas accumulate', () => assert.ok(Math.abs(simulateWheel(Array(100).fill(-1)) - Math.exp(0.1)) <= 0.01));
test('a gesture restarts from the host scale after another zoom route', () => assert.equal(wheelZoomGesture({ target:1.234, applied:1.23 }, 2, 1).target, 2));
test('a gesture continues from its unrounded target', () => assert.equal(wheelZoomGesture({ target:1.004, applied:1 }, 1, 1).target, 1.004));
test('the target is clamped so overshoot past 800% does not build up', () => assert.equal(wheelZoomGesture({ target:8, applied:8 }, 8, 2).target, 8));
test('roundViewerScale matches pdf.js rounding to 0.01', () => assert.equal(roundViewerScale(1.10517), 1.11));
