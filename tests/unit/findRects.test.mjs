import test from 'node:test';
import assert from 'node:assert/strict';
import { fontExtents, textRangeRect, occurrenceRects } from '../../src/viewer/findRects.mjs';

const close = (actual, expected) => {
  for (const key of Object.keys(expected)) assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key}: ${actual[key]} != ${expected[key]}`);
};
const item = { str: 'abcd', width: 40, transform: [10, 0, 0, 10, 100, 200], fontName: 'f1' };

test('missing font metrics fall back to 0.8 ascent', () => close(fontExtents(undefined), { ascent: 0.8, descent: -0.2 }));
test('font descent alone sets the ascent', () => close(fontExtents({ descent: -0.3 }), { ascent: 0.7, descent: -0.3 }));
test('a zero descent counts as missing', () => close(fontExtents({ ascent: 0.75, descent: 0 }), { ascent: 0.75, descent: -0.25 }));
test('implausible metrics are ignored', () => close(fontExtents({ ascent: 40, descent: -30 }), { ascent: 0.8, descent: -0.2 }));

test('spreads characters evenly without a measure', () => close(textRangeRect(item, 1, 3), { x: 110, y: 198, width: 20, height: 10 }));
test('uses the font ascent and descent', () => close(textRangeRect(item, 0, 4, { ascent: 0.9, descent: -0.25 }), { x: 100, y: 197.5, width: 40, height: 11.5 }));
test('places the range by measured widths', () => {
  const measure = text => [...text].reduce((sum, ch) => sum + (ch === 'a' ? 3 : 1), 0);
  close(textRangeRect(item, 1, 2, null, measure), { x: 120, width: 6.666666666666667 });
});
test('passes the style font family to the measure', () => {
  const families = new Set();
  textRangeRect(item, 1, 2, { fontFamily: 'monospace' }, (text, family) => { families.add(family); return text.length; });
  assert.deepEqual([...families], ['monospace']);
});
test('rotated text gets its bounding box', () => {
  const rotated = { str: 'ab', width: 20, transform: [0, 10, -10, 0, 100, 200] };
  close(textRangeRect(rotated, 0, 2), { x: 92, y: 200, width: 10, height: 20 });
});
test('rejects items without geometry or an empty range', () => {
  assert.equal(textRangeRect({ str: 'abc' }, 0, 1), null);
  assert.equal(textRangeRect(item, 2, 2), null);
  assert.equal(textRangeRect({ ...item, str: '' }, 0, 1), null);
});
test('a match across two items yields one box per item', () => {
  const entries = [
    { item, start: 0, end: 4 },
    { item: { str: 'efgh', width: 40, transform: [10, 0, 0, 10, 100, 180] }, start: 5, end: 9 },
  ];
  const rects = occurrenceRects(entries, 2, 7);
  assert.equal(rects.length, 2);
  close(rects[0], { x: 120, width: 20 });
  close(rects[1], { x: 100, y: 178, width: 20 });
});
test('looks styles up by font name', () => {
  const [rect] = occurrenceRects([{ item, start: 0, end: 4 }], 0, 4, { f1: { ascent: 1, descent: -0.5 } });
  close(rect, { y: 195, height: 15 });
});
