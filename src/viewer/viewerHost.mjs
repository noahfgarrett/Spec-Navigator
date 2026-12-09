// The only code that touches pdf.js's PDFViewer. The app talks to this small
// boundary so qa-test.js can swap in a fake (pdf.js cannot lay out pages in jsdom).
//
// Reads `globalThis.pdfjsLib` (core) and `globalThis.pdfjsViewer` (web viewer) at
// call time; both are inlined into the standalone HTML by build-standalone.js.

// 2^25 (~33.5 MP) per page canvas: below the old 48 MP focused-page budget to cut
// memory. pdf.js lowers its output scale for pages that would exceed it.
export const VIEWER_MAX_CANVAS_PIXELS = 33554432;

const HOST_EVENTS = new Set(['pagechanging', 'scalechanging', 'pagerendered', 'textlayerrendered']);
const PRESET_SCALES = new Set(['page-width', 'page-fit', 'page-height', 'page-actual', 'auto']);
const ZOOM_DRAWING_DELAY_MS = 150;

function abortError() {
  const error = new Error('The viewer document was closed before it finished opening.');
  error.name = 'AbortError';
  return error;
}

function requireLibraries() {
  const lib = globalThis.pdfjsLib;
  const web = globalThis.pdfjsViewer;
  if (!lib || !web?.PDFViewer) throw new Error('The built-in PDF viewer could not start.');
  return { lib, web };
}

/**
 * @param {{container: HTMLElement, viewer: HTMLElement, maxCanvasPixels: number}} options
 */
export function createViewerHost({ container, viewer, maxCanvasPixels }) {
  const { lib, web } = requireLibraries();
  const eventBus = new web.EventBus();
  const linkService = new web.PDFLinkService({ eventBus, externalLinkTarget: web.LinkTarget?.BLANK });
  // No outputScale / pixel-ratio options: pdf.js reads devicePixelRatio itself.
  const pdfViewer = new web.PDFViewer({
    container,
    viewer,
    eventBus,
    linkService,
    textLayerMode: 1,
    removePageBorders: false,
    maxCanvasPixels,
    // The annotation editor installs global copy/paste/undo key handlers we do not want.
    annotationEditorMode: lib.AnnotationEditorType?.DISABLE ?? -1,
  });
  linkService.setViewer(pdfViewer);

  let loadingTask = null;
  let pdfDocument = null;
  let generation = 0;
  let cancelPendingInit = null;

  // pdf.js only tracks container height on resize; refit preset zooms (fit width)
  // and re-render newly exposed pages, as pdf.js's own app does on window resize.
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (!pdfViewer.pdfDocument) return;
      const value = pdfViewer.currentScaleValue;
      if (PRESET_SCALES.has(value)) pdfViewer.currentScaleValue = value;
      pdfViewer.update();
    })
    : null;
  resizeObserver?.observe(container);

  function waitForPagesInit(doc, isCurrent) {
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        eventBus.off('pagesinit', onInit);
        if (cancelPendingInit === cancel) cancelPendingInit = null;
        if (error) reject(error); else resolve();
      };
      const onInit = () => finish(isCurrent() ? null : abortError());
      const cancel = () => finish(abortError());
      cancelPendingInit = cancel;
      eventBus.on('pagesinit', onInit);
      pdfViewer.setDocument(doc);
      linkService.setDocument(doc, null);
      pdfViewer.pagesPromise?.catch((error) => finish(error));
    });
  }

  function releasePages() {
    for (let index = 0; index < pdfViewer.pagesCount; index++) {
      // PDFPageView.destroy() zeroes its canvas (width = height = 0) and cleans up the page.
      pdfViewer.getPageView(index)?.destroy();
    }
  }

  async function close() {
    generation++;
    const cancel = cancelPendingInit;
    cancelPendingInit = null;
    cancel?.();
    const task = loadingTask;
    loadingTask = null;
    pdfDocument = null;
    try {
      releasePages();
      pdfViewer.setDocument(null);
      linkService.setDocument(null, null);
    } finally {
      if (task) await task.destroy();
    }
  }

  async function open(bytes, opts = {}) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('ViewerHost.open expects a Uint8Array.');
    if (loadingTask || pdfViewer.pdfDocument) await close();
    const openGeneration = ++generation;
    const isCurrent = () => openGeneration === generation;
    const task = lib.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
    loadingTask = task;
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      if (loadingTask === task) loadingTask = null;
      throw isCurrent() ? error : abortError();
    }
    if (!isCurrent()) throw abortError();
    pdfDocument = doc;
    await waitForPagesInit(doc, isCurrent);
    pdfViewer.currentScaleValue = opts.scale ?? 'page-width';
    const page = opts.page;
    if (Number.isInteger(page) && page >= 1 && page <= doc.numPages) pdfViewer.currentPageNumber = page;
    return { numPages: doc.numPages };
  }

  function pageView(pageIndex) {
    if (!pdfDocument || !Number.isInteger(pageIndex) || pageIndex < 0) return null;
    return pdfViewer.getPageView(pageIndex) || null;
  }

  return {
    open,
    close,
    get pdfDocument() { return pdfDocument; },
    get numPages() { return pdfDocument ? pdfDocument.numPages : 0; },
    get currentPage() { return pdfDocument ? pdfViewer.currentPageNumber : 0; },
    set currentPage(pageNumber) {
      if (!pdfDocument || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdfDocument.numPages) return;
      pdfViewer.currentPageNumber = pageNumber;
    },
    get scale() { return pdfViewer.currentScale; },
    /**
     * @param {number|'page-width'|'page-fit'} value
     * @param {[number, number]} [origin] pointer position in client (viewport) coordinates
     */
    setScale(value, origin) {
      if (!pdfDocument) return;
      if (Array.isArray(origin) && typeof value === 'number' && value > 0) {
        // pdf.js subtracts the container's offsetTop/offsetLeft from origin, so shift the
        // client point into that frame; otherwise the anchor drifts by the sidebar width.
        const rect = container.getBoundingClientRect();
        const [top, left] = pdfViewer.containerTopLeft;
        pdfViewer.updateScale({
          scaleFactor: value / pdfViewer.currentScale,
          origin: [origin[0] - rect.left + left, origin[1] - rect.top + top],
          drawingDelay: ZOOM_DRAWING_DELAY_MS,
        });
        return;
      }
      pdfViewer.currentScaleValue = value;
    },
    pageElement(pageIndex) { return pageView(pageIndex)?.div || null; },
    pageTextLayer(pageIndex) { return pageView(pageIndex)?.textLayer?.div || null; },
    pageViewport(pageIndex) { return pageView(pageIndex)?.viewport || null; },
    on(name, cb) {
      if (!HOST_EVENTS.has(name)) throw new Error(`Unsupported viewer event: ${name}`);
      eventBus.on(name, cb);
      return () => eventBus.off(name, cb);
    },
  };
}
