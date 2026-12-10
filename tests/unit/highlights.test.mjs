import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  HIGHLIGHT_COLORS, MAX_HIGHLIGHTS, normalizeHighlight, normalizeHighlights, migrateLegacyHighlights, mergeLineRects,
  reanchorHighlight, highlightSpecKey, textLayerSelectionBounds, pageTextOffset, pageFractionRectToPdf,
} from '../../src/highlights.mjs';

// Brief tests (verbatim).
test('legacy mark gets yellow', () => assert.equal(normalizeHighlight({id:'1',projectId:'p',specNumber:'26_05_19_00',pageIndex:0,text:'x',rects:[{x:1,y:1,width:5,height:5}]}).color, 'yellow'));
test('migrates by legacy key', () => { const r = migrateLegacyHighlights([{id:'1',specKey:'D/a.pdf|10',pageIndex:0,text:'t',rects:[{x:1,y:1,width:1,height:1}]}],'p',new Map([['D/a.pdf|10','26_05_19_00']])); assert.equal(r.migrated[0].specNumber,'26_05_19_00'); assert.equal(r.remaining.length,0); });
test('unmapped legacy marks are kept', () => assert.equal(migrateLegacyHighlights([{id:'1',specKey:'other|1',pageIndex:0,text:'t',rects:[{x:1,y:1,width:1,height:1}]}],'p',new Map()).remaining.length, 1));
test('merges adjacent rects on a line', () => assert.equal(mergeLineRects([{x:0,y:10,width:20,height:10},{x:20,y:10.5,width:15,height:10}]).length, 1));
test('reanchors on a nearby page', () => assert.deepEqual(reanchorHighlight({pageIndex:2,text:'Type MC'}, ['a','b','c','x Type MC y']), {pageIndex:3,start:2,end:9}));
test('unfindable text returns null', () => assert.equal(reanchorHighlight({pageIndex:0,text:'gone'}, ['a','b']), null));

const valid = { id:'1', projectId:'p', specNumber:'26_05_19_00', pageIndex:0, text:'x', rects:[{ x:1, y:1, width:5, height:5 }] };

test('the four colors are the spec hex values', () => {
  assert.deepEqual({ ...HIGHLIGHT_COLORS }, { yellow:'#FFE45C', green:'#8BE38B', blue:'#8CC8FF', pink:'#FF9BC8' });
});

test('a known color is kept and an unknown one becomes yellow', () => {
  assert.equal(normalizeHighlight({ ...valid, color:'pink' }).color, 'pink');
  assert.equal(normalizeHighlight({ ...valid, color:'toString' }).color, 'yellow');
});

test('normalize keeps the validation limits: 500 characters, 80 rects, non-zero sizes', () => {
  const rects = Array.from({ length:90 }, (_, i) => ({ x:i, y:1, width:i % 2 ? 2 : 0, height:3 }));
  const h = normalizeHighlight({ ...valid, text:'a'.repeat(600), rects });
  assert.equal(h.text.length, 500);
  assert.ok(h.rects.length <= 80);
  assert.ok(h.rects.every((rect) => rect.width > 0 && rect.height > 0));
});

test('normalize rejects marks without project, spec, page or rects', () => {
  assert.equal(normalizeHighlight(null), null);
  assert.equal(normalizeHighlight({ ...valid, projectId:'' }), null);
  assert.equal(normalizeHighlight({ ...valid, specNumber:undefined }), null);
  assert.equal(normalizeHighlight({ ...valid, pageIndex:-1 }), null);
  assert.equal(normalizeHighlight({ ...valid, rects:[{ x:1, y:1, width:0, height:4 }] }), null);
});

test('normalize keeps fileKey and unplaced, and drops unknown fields', () => {
  const h = normalizeHighlight({ ...valid, fileKey:'D/a.pdf|10', unplaced:true, specKey:'old' });
  assert.equal(h.fileKey, 'D/a.pdf|10');
  assert.equal(h.unplaced, true);
  assert.equal('specKey' in h, false);
  assert.equal('unplaced' in normalizeHighlight(valid), false);
});

test('normalizeHighlights drops invalid entries and keeps the newest 5,000', () => {
  const list = Array.from({ length:MAX_HIGHLIGHTS + 3 }, (_, i) => ({ ...valid, id:String(i) }));
  const kept = normalizeHighlights([null, ...list]);
  assert.equal(kept.length, MAX_HIGHLIGHTS);
  assert.equal(kept[0].id, '3');
  assert.deepEqual(normalizeHighlights('nope'), []);
});

test('migrated marks are yellow, keep the old file key and their rects stay page fractions', () => {
  const { migrated } = migrateLegacyHighlights([{ id:'1', specKey:'D/a.pdf|10', pageIndex:2, text:'t', rects:[{ x:.1, y:.2, width:.3, height:.02 }] }], 'p', new Map([['D/a.pdf|10', '26_05_19_00:DAT']]));
  assert.equal(migrated[0].color, 'yellow');
  assert.equal(migrated[0].projectId, 'p');
  assert.equal(migrated[0].specNumber, '26_05_19_00:DAT');
  assert.equal(migrated[0].fileKey, 'D/a.pdf|10');
  assert.equal(migrated[0].pageFractions, true);
});

test('malformed legacy marks are neither migrated nor kept', () => {
  const r = migrateLegacyHighlights([null, { specKey:7 }, { id:'2', specKey:'D/a.pdf|10', pageIndex:0, rects:[] }], 'p', new Map([['D/a.pdf|10', 'x']]));
  assert.equal(r.migrated.length, 0);
  assert.equal(r.remaining.length, 0);
  assert.deepEqual(migrateLegacyHighlights(undefined, 'p', new Map()), { migrated:[], remaining:[] });
});

test('merging keeps separate lines and far-apart rects apart', () => {
  const merged = mergeLineRects([
    { x:0, y:100, width:20, height:10 },
    { x:22, y:100, width:20, height:10 }, // word gap on the same line: merged
    { x:0, y:86, width:30, height:10 }, // next line
    { x:200, y:100, width:20, height:10 }, // another column on the first line
  ]);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.find((rect) => rect.y === 100 && rect.x === 0), { x:0, y:100, width:42, height:10 });
});

test('merging unions the vertical extent', () => {
  assert.deepEqual(mergeLineRects([{ x:0, y:10, width:20, height:10 }, { x:20, y:10.5, width:15, height:10 }]), [{ x:0, y:10, width:35, height:10.5 }]);
  assert.deepEqual(mergeLineRects([]), []);
});

test('reanchoring prefers the same page and tolerates whitespace differences', () => {
  assert.deepEqual(reanchorHighlight({ pageIndex:1, text:'Type MC' }, ['Type MC', 'a Type  MC', 'Type MC']), { pageIndex:1, start:2, end:10 });
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:' Type\nMC ' }, ['x Type MC']), { pageIndex:0, start:2, end:9 });
});

test('reanchoring stays within the radius and skips missing pages', () => {
  assert.equal(reanchorHighlight({ pageIndex:0, text:'far' }, ['a', 'b', 'c', 'far']), null);
  assert.deepEqual(reanchorHighlight({ pageIndex:5, text:'end' }, ['a', 'b', 'c', 'the end']), { pageIndex:3, start:4, end:7 });
  assert.deepEqual(reanchorHighlight({ pageIndex:1, text:'x' }, [undefined, undefined, 'x']), { pageIndex:2, start:0, end:1 });
  assert.equal(reanchorHighlight({ pageIndex:0, text:'  ' }, ['  ']), null);
});

test('spec keys add optional-file markers', () => {
  assert.equal(highlightSpecKey({ specCode:'23_11_13_00', pdf:{ path:'a.pdf', optionalFlags:[] } }), '23_11_13_00');
  assert.equal(highlightSpecKey({ specCode:'23_11_13_00', pdf:{ path:'a.pdf', optional:true, optionalFlags:['hyphen', 'dat'] } }), '23_11_13_00:DAT:BLDG');
  assert.equal(highlightSpecKey({ specCode:'23_11_13_00', pdf:{ path:'a.pdf', optional:true, optionalFlags:['tbl'] } }), '23_11_13_00:TBL');
  assert.equal(highlightSpecKey({ specCode:'', pdf:{ path:'Demo/Read Me.pdf' } }), 'file:Demo/Read Me.pdf');
  assert.equal(highlightSpecKey(null), '');
});

test('page fractions convert to PDF points through the viewport transform', () => {
  const viewport = { width:612, height:792, transform:[1, 0, 0, -1, 0, 792] };
  const rect = pageFractionRectToPdf({ x:.5, y:.25, width:.25, height:.125 }, viewport);
  assert.deepEqual(rect, { x:306, y:495, width:153, height:99 });
  assert.equal(pageFractionRectToPdf({ x:.1, y:.1, width:.1, height:.1 }, { width:0, height:792, transform:[1, 0, 0, -1, 0, 792] }), null);
});

test('page text offsets map span positions to item ranges, scaling when normalization changed the length', () => {
  const entries = [{ start:0, end:5 }, { start:6, end:10 }];
  assert.equal(pageTextOffset(entries, { index:1, offset:2, length:4 }), 8);
  assert.equal(pageTextOffset(entries, { index:0, offset:5, length:5 }), 5);
  assert.equal(pageTextOffset(entries, { index:1, offset:3, length:6 }), 8); // a 6-char span for a 4-char item
  assert.equal(pageTextOffset(entries, { index:2, offset:0, length:1 }), null);
});

// pdf.js 4.10 text layer: one span per non-empty item (some inside markedContent spans), <br> at EOL.
function textLayerDom() {
  const dom = new JSDOM(`<div class="page"><div class="canvasWrapper"></div><div class="textLayer"><span role="presentation">Alpha beta</span><br role="presentation"><span class="markedContent"><span role="presentation">Gamma</span></span><span role="presentation">Delta</span><div class="endOfContent"></div></div></div><div class="page"><div class="textLayer"><span role="presentation">Next page</span></div></div>`);
  const document = dom.window.document;
  const [layer, nextLayer] = document.querySelectorAll('.textLayer');
  const spans = [...layer.querySelectorAll('span[role="presentation"]')];
  return { document, layer, nextLayer, spans };
}

test('a selection inside the text layer maps to span indexes and offsets', () => {
  const { document, layer, spans } = textLayerDom();
  const range = document.createRange();
  range.setStart(spans[0].firstChild, 6);
  range.setEnd(spans[1].firstChild, 3);
  assert.deepEqual(textLayerSelectionBounds(range, layer), { start:{ index:0, offset:6, length:10 }, end:{ index:1, offset:3, length:5 }, spanCount:3 });
});

test('a boundary between spans resolves to the next span start or the previous span end', () => {
  const { document, layer, spans } = textLayerDom();
  const range = document.createRange();
  range.setStart(layer, 1); // just before the <br>
  range.setEnd(layer, 3); // after the markedContent span, before Delta
  assert.deepEqual(textLayerSelectionBounds(range, layer), { start:{ index:1, offset:0, length:5 }, end:{ index:1, offset:5, length:5 }, spanCount:3 });
  range.setEnd(spans[2].firstChild, 2);
  assert.equal(textLayerSelectionBounds(range, layer).end.index, 2);
});

test('a selection crossing pages is clamped to each page', () => {
  const { document, layer, nextLayer, spans } = textLayerDom();
  const range = document.createRange();
  range.setStart(spans[2].firstChild, 1);
  range.setEnd(nextLayer.querySelector('span').firstChild, 4);
  assert.deepEqual(textLayerSelectionBounds(range, layer), { start:{ index:2, offset:1, length:5 }, end:{ index:2, offset:5, length:5 }, spanCount:3 });
  assert.deepEqual(textLayerSelectionBounds(range, nextLayer), { start:{ index:0, offset:0, length:9 }, end:{ index:0, offset:4, length:9 }, spanCount:1 });
});

test('a selection outside the text layer or covering no text gives null', () => {
  const { document, layer, nextLayer } = textLayerDom();
  const range = document.createRange();
  range.selectNodeContents(nextLayer);
  assert.equal(textLayerSelectionBounds(range, layer), null);
  range.setStart(layer, 4); // after the last span, before endOfContent
  range.setEnd(layer, 5);
  assert.equal(textLayerSelectionBounds(range, layer), null);
});

// Tagged PDFs (pdf.js 4.10 with a struct tree): every text span sits inside nested `.markedContent` wrappers,
// spans that point at annotations lose role="presentation" (aria-owns), and figures with alt text get an
// empty `span[role="img"]` appended to their marked-content wrapper. Only the text spans map to items.
function taggedTextLayerDom() {
  const dom = new JSDOM(`<div class="textLayer"><span class="markedContent" id="mc0"><span class="markedContent" id="mc1"><span role="presentation">Seniors</span></span><span class="markedContent" id="mc2"><span role="img" aria-label="Logo"></span></span></span><br role="presentation"><span class="markedContent" id="mc3"><span aria-owns="annot-1">income</span><span role="presentation">limit</span></span><div class="endOfContent"></div></div>`);
  const document = dom.window.document;
  const layer = document.querySelector('.textLayer');
  return { document, layer, text:[...layer.querySelectorAll('span:not(.markedContent):not([role="img"])')] };
}

test('tagged text layers count only text spans: not figure images, including spans without a role', () => {
  const { document, layer, text } = taggedTextLayerDom();
  const range = document.createRange();
  range.setStart(text[0].firstChild, 2);
  range.setEnd(text[1].firstChild, 3);
  assert.deepEqual(textLayerSelectionBounds(range, layer), { start:{ index:0, offset:2, length:7 }, end:{ index:1, offset:3, length:6 }, spanCount:3 });
});

test('a boundary inside a figure image span resolves to the neighbouring text spans', () => {
  const { document, layer, text } = taggedTextLayerDom();
  const image = layer.querySelector('[role="img"]');
  const range = document.createRange();
  range.setStart(image, 0);
  range.setEnd(text[2].firstChild, 5);
  assert.deepEqual(textLayerSelectionBounds(range, layer), { start:{ index:1, offset:0, length:6 }, end:{ index:2, offset:5, length:5 }, spanCount:3 });
});

test('reanchoring on the origin page picks the occurrence closest to the stored text offset', () => {
  const page = 'Type MC here. Type MC there. Type MC again.';
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:'Type MC', textStart:31 }, [page]), { pageIndex:0, start:29, end:36 });
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:'Type MC', textStart:16 }, [page]), { pageIndex:0, start:14, end:21 });
});

test('without an offset, the origin page picks the occurrence closest to the old rects, else the first', () => {
  const page = 'Type MC here. Type MC there. Type MC again.';
  const matchY = (pageIndex, start) => 700 - start; // later occurrences sit lower on the page
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:'Type MC', rects:[{ x:0, y:672, width:10, height:10 }] }, [page], 2, { matchY }), { pageIndex:0, start:29, end:36 });
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:'Type MC', rects:[{ x:0, y:672, width:10, height:10 }] }, [page]), { pageIndex:0, start:0, end:7 });
});

test('nearby pages keep the first occurrence', () => {
  assert.deepEqual(reanchorHighlight({ pageIndex:0, text:'Type MC', textStart:20 }, ['gone', 'Type MC a. Type MC b. Type MC c.']), { pageIndex:1, start:0, end:7 });
});

test('textStart is kept when it is a non-negative integer', () => {
  assert.equal(normalizeHighlight({ ...valid, textStart:12 }).textStart, 12);
  assert.equal('textStart' in normalizeHighlight({ ...valid, textStart:-1 }), false);
  assert.equal('textStart' in normalizeHighlight({ ...valid, textStart:'3' }), false);
});
