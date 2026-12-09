import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewerHost, deviceAlignOffset, PAGE_ALIGN_PROPERTY, VIEWER_MAX_CANVAS_PIXELS } from '../../src/viewer/viewerHost.mjs';

// Minimal stand-ins for pdfjsLib / pdfjsViewer. They model only the parts of the
// pdf.js 4.10 API the host touches, so the tests pin the host's contract.
function installFakePdfJs({ failGetDocument = null, holdDocument = false, holdPagesInit = false } = {}) {
  const log = { viewers: [], tasks: [], destroyedPages: [], updateScale: [], scaleValues: [], linkDocuments: [] };

  class EventBus {
    constructor() { this.listeners = new Map(); }
    on(name, cb) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(cb); }
    off(name, cb) { this.listeners.get(name)?.delete(cb); }
    dispatch(name, event) { for (const cb of [...(this.listeners.get(name) || [])]) cb({ source: null, ...event }); }
  }

  class PDFLinkService {
    constructor(options) { this.options = options; }
    setViewer(viewer) { this.viewer = viewer; }
    setDocument(doc) { log.linkDocuments.push(doc); }
  }

  class PDFViewer {
    constructor(options) {
      this.options = options;
      this.eventBus = options.eventBus;
      this.container = options.container;
      this.pdfDocument = null;
      this.pages = [];
      this.currentScale = 1;
      this.currentPageNumber = 1;
      this.containerTopLeft = [10, 20];
      log.viewers.push(this);
    }
    get pagesCount() { return this.pages.length; }
    get pagesPromise() { return this.pdfDocument ? Promise.resolve() : null; }
    set currentScaleValue(value) { log.scaleValues.push(value); this.currentScale = typeof value === 'number' ? value : 1.5; }
    setDocument(doc) {
      this.pdfDocument = doc;
      this.pages = [];
      if (!doc) return;
      this.pages = Array.from({ length: doc.numPages }, (_, index) => ({
        div: { id: `page-${index}` },
        textLayer: { div: { id: `text-${index}` } },
        viewport: { width: 816, height: 1056 },
        destroy() { log.destroyedPages.push(index); },
      }));
      if (!holdPagesInit) setTimeout(() => { if (this.pdfDocument === doc) this.eventBus.dispatch('pagesinit', {}); }, 0);
    }
    getPageView(index) { return this.pages[index]; }
    updateScale(options) { log.updateScale.push(options); }
    update() {}
  }

  globalThis.pdfjsViewer = { PDFViewer, EventBus, PDFLinkService, LinkTarget: { BLANK: 2 } };
  globalThis.pdfjsLib = {
    AnnotationEditorType: { DISABLE: -1 },
    getDocument(params) {
      const task = { params, destroyed: false };
      let rejectLoad;
      task.promise = failGetDocument
        ? Promise.reject(failGetDocument)
        : new Promise((resolve, reject) => {
          rejectLoad = reject;
          if (!holdDocument) resolve({ numPages: 3 });
        });
      task.destroy = async () => { task.destroyed = true; rejectLoad?.(new Error('Worker was destroyed')); };
      log.tasks.push(task);
      return task;
    },
  };
  return log;
}

function fakeContainer() {
  return { getBoundingClientRect: () => ({ left: 300, top: 100, right: 1300, bottom: 900, width: 1000, height: 800 }) };
}

function makeHost(log) {
  const host = createViewerHost({ container: fakeContainer(), viewer: {}, maxCanvasPixels: VIEWER_MAX_CANVAS_PIXELS });
  return { host, viewer: log.viewers.at(-1) };
}

test('max canvas pixels constant is 2^25', () => assert.equal(VIEWER_MAX_CANVAS_PIXELS, 33554432));

test('PDFViewer gets the text layer, page borders and canvas cap with no custom output scale', () => {
  const log = installFakePdfJs();
  const { viewer } = makeHost(log);
  assert.equal(viewer.options.textLayerMode, 1);
  assert.equal(viewer.options.removePageBorders, false);
  assert.equal(viewer.options.maxCanvasPixels, 33554432);
  for (const key of Object.keys(viewer.options)) assert.doesNotMatch(key, /outputScale|pixelRatio/i);
});

test('open resolves the page count and fits width by default', async () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  const result = await host.open(new Uint8Array([1, 2, 3]));
  assert.deepEqual(result, { numPages: 3 });
  assert.equal(host.numPages, 3);
  assert.deepEqual(log.scaleValues, ['page-width']);
  assert.equal(log.tasks[0].params.data.length, 3);
});

test('open applies the requested page and numeric scale', async () => {
  const log = installFakePdfJs();
  const { host, viewer } = makeHost(log);
  await host.open(new Uint8Array([1]), { page: 3, scale: 1.25 });
  assert.equal(viewer.currentPageNumber, 3);
  assert.equal(host.currentPage, 3);
  assert.equal(host.scale, 1.25);
});

test('open ignores an out-of-range restore page', async () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  await host.open(new Uint8Array([1]), { page: 99 });
  assert.equal(host.currentPage, 1);
});

test('open rejects a non-Uint8Array', async () => {
  installFakePdfJs();
  const host = createViewerHost({ container: fakeContainer(), viewer: {}, maxCanvasPixels: 1 });
  await assert.rejects(host.open([1, 2, 3]), TypeError);
});

test('a failed load rejects open and leaves the host reusable', async () => {
  const log = installFakePdfJs({ failGetDocument: new Error('Invalid PDF structure') });
  const { host } = makeHost(log);
  await assert.rejects(host.open(new Uint8Array([1])), /Invalid PDF structure/);
  assert.equal(log.tasks[0].destroyed, true, 'a failed load must free its worker');
  assert.equal(host.numPages, 0);
  await host.close();
});

test('close frees every page, clears the viewer and destroys the document', async () => {
  const log = installFakePdfJs();
  const { host, viewer } = makeHost(log);
  await host.open(new Uint8Array([1]));
  await host.close();
  assert.deepEqual(log.destroyedPages, [0, 1, 2]);
  assert.equal(viewer.pdfDocument, null);
  assert.equal(log.linkDocuments.at(-1), null);
  assert.equal(log.tasks[0].destroyed, true);
  assert.equal(host.numPages, 0);
  assert.equal(host.pdfDocument, null);
});

test('close during a pending open rejects that open with AbortError', async () => {
  const log = installFakePdfJs({ holdDocument: true });
  const { host } = makeHost(log);
  const pending = host.open(new Uint8Array([1]));
  await host.close();
  await assert.rejects(pending, error => error.name === 'AbortError' || /destroyed/.test(error.message));
  assert.equal(log.tasks[0].destroyed, true);
});

test('close while pages initialize rejects that open and frees the document', async () => {
  const log = installFakePdfJs({ holdPagesInit: true });
  const { host, viewer } = makeHost(log);
  const pending = host.open(new Uint8Array([1]));
  while (!viewer.pdfDocument) await new Promise(resolve => setTimeout(resolve, 0));
  await host.close();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(viewer.pdfDocument, null);
  assert.equal(log.tasks[0].destroyed, true);
});

test('setScale with an origin uses updateScale anchored in container coordinates', async () => {
  const log = installFakePdfJs();
  const { host, viewer } = makeHost(log);
  await host.open(new Uint8Array([1]), { scale: 1 });
  host.setScale(2, [400, 300]);
  assert.equal(log.updateScale.length, 1);
  const call = log.updateScale[0];
  assert.equal(call.scaleFactor, 2);
  assert.equal(call.drawingDelay, 150);
  // pdf.js subtracts containerTopLeft ([top, left] = [10, 20]); the result must equal the pointer
  // offset inside the container's box (400-300, 300-100).
  assert.deepEqual([call.origin[0] - viewer.containerTopLeft[1], call.origin[1] - viewer.containerTopLeft[0]], [100, 200]);
});

test('setScale without an origin sets the scale value directly', async () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  await host.open(new Uint8Array([1]));
  host.setScale('page-fit');
  assert.equal(log.scaleValues.at(-1), 'page-fit');
  assert.equal(log.updateScale.length, 0);
});

test('setScale before a document is open is a no-op', () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  host.setScale(2, [1, 1]);
  assert.equal(log.updateScale.length, 0);
});

test('page accessors expose pdf.js page parts and return null out of range', async () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  await host.open(new Uint8Array([1]));
  assert.equal(host.pageElement(1).id, 'page-1');
  assert.equal(host.pageTextLayer(2).id, 'text-2');
  assert.equal(host.pageViewport(0).width, 816);
  assert.equal(host.pageElement(7), null);
  assert.equal(host.pageTextLayer(-1), null);
  assert.equal(host.pageViewport(3), null);
});

test('on returns an unsubscribe function', () => {
  const log = installFakePdfJs();
  const { host, viewer } = makeHost(log);
  const seen = [];
  const off = host.on('pagechanging', event => seen.push(event.pageNumber));
  viewer.eventBus.dispatch('pagechanging', { pageNumber: 2 });
  off();
  viewer.eventBus.dispatch('pagechanging', { pageNumber: 3 });
  assert.deepEqual(seen, [2]);
});

test('on rejects unknown event names', () => {
  const log = installFakePdfJs();
  const { host } = makeHost(log);
  assert.throws(() => host.on('documentloaded', () => {}), /Unsupported/);
});

test('align offset is zero on a whole device pixel', () => {
  assert.equal(deviceAlignOffset(350, 1), 0);
  assert.equal(deviceAlignOffset(350.4, 1.25), 0); // 438 device px
  assert.equal(deviceAlignOffset(100.5, 2), 0); // 201 device px
});

test('align offset moves a half-pixel page onto the next pixel at 100%', () => assert.equal(deviceAlignOffset(350.5, 1), 0.5));

test('align offset accounts for 125% and 150% scaling', () => {
  assert.ok(Math.abs(deviceAlignOffset(350.5, 1.25) - 0.7) < 1e-9); // 438.125 -> 439
  assert.ok(Math.abs(deviceAlignOffset(330.2, 1.5) - (496 - 495.3) / 1.5) < 1e-9);
});

test('align offset always lands on a whole device pixel and stays under one', () => {
  for (const dpr of [1, 1.25, 1.5, 1.75, 2]) {
    for (let left = 0; left < 3; left += 0.037) {
      const offset = deviceAlignOffset(left, dpr);
      assert.ok(offset >= 0 && offset < 1 / dpr + 1e-9);
      const device = (left + offset) * dpr;
      assert.ok(Math.abs(device - Math.round(device)) < 0.011, `${left}@${dpr}`);
    }
  }
});

test('align offset tolerates float noise and bad input', () => {
  assert.equal(deviceAlignOffset(350.0004, 1), 0);
  assert.equal(deviceAlignOffset(NaN, 1), 0);
  assert.equal(deviceAlignOffset(10.5, 0), 0.5);
});

test('host shifts pages onto a device pixel after open', async () => {
  const log = installFakePdfJs();
  const properties = new Map();
  const viewerElement = { style: { setProperty: (name, value) => properties.set(name, value), getPropertyValue: name => properties.get(name) || '' } };
  const host = createViewerHost({ container: fakeContainer(), viewer: viewerElement, maxCanvasPixels: 1 });
  const fakeViewer = log.viewers.at(-1);
  await host.open(new Uint8Array([1]));
  fakeViewer.pages[0].div.getBoundingClientRect = () => ({ left: 350.5 + (parseFloat(properties.get(PAGE_ALIGN_PROPERTY)) || 0) });
  fakeViewer.eventBus.dispatch('scalechanging', { scale: 1 });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(properties.get(PAGE_ALIGN_PROPERTY), '0.5px');
  fakeViewer.eventBus.dispatch('scalechanging', { scale: 1 });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(properties.get(PAGE_ALIGN_PROPERTY), '0.5px', 'realigning an aligned page keeps the same offset');
});
