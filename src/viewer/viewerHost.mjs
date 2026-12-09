// The only code that touches pdf.js's PDFViewer. The app talks to this small
// boundary so qa-test.js can swap in a fake (pdf.js cannot lay out pages in jsdom).
//
// Reads `globalThis.pdfjsLib` (core) and `globalThis.pdfjsViewer` (web viewer) at
// call time; both are inlined into the standalone HTML by build-standalone.js.

// 2^25 (~33.5 MP) per page canvas: below the old 48 MP focused-page budget to cut
// memory. pdf.js lowers its output scale for pages that would exceed it.
export const VIEWER_MAX_CANVAS_PIXELS = 33554432;

const HOST_EVENTS = new Set(['pagechanging', 'scalechanging', 'pagerender', 'pagerendered', 'textlayerrendered']);
const PRESET_SCALES = new Set(['page-width', 'page-fit', 'page-height', 'page-actual', 'auto']);
const ZOOM_DRAWING_DELAY_MS = 150;
// Set on the pdf.js viewer element; `.page` (already position:relative) reads it as `left`.
export const PAGE_ALIGN_PROPERTY = '--page-align-x';
const ALIGN_TOLERANCE_DEVICE_PX = 0.01;

/**
 * pdf.js centres pages with `margin: auto`, so an odd (container - page) width, or a container
 * that itself starts mid-pixel (e.g. a 330px sidebar at 125% scaling), puts the canvas between
 * device pixels and blurs it. Returns the CSS-px shift in [0, 1/dpr) that moves a page whose
 * unshifted left edge is `left` (client CSS px) onto a whole device pixel.
 */
export function deviceAlignOffset(left, devicePixelRatio) {
  const dpr = Number(devicePixelRatio) > 0 ? Number(devicePixelRatio) : 1;
  const devicePosition = Number(left) * dpr;
  if (!Number.isFinite(devicePosition)) return 0;
  const shortfall = Math.ceil(devicePosition) - devicePosition;
  if (shortfall < ALIGN_TOLERANCE_DEVICE_PX || 1 - shortfall < ALIGN_TOLERANCE_DEVICE_PX) return 0;
  return shortfall / dpr;
}

/**
 * Scroll delta (CSS px) that puts the page point under the pointer back under it after a zoom.
 * pdf.js's origin math assumes pages scale about the container's corner, but a page narrower than
 * the container is centred, and that centring margin collapses as the page outgrows it (a ~34 px
 * jump on the first zoom-in from fit width). `pageStartBefore`/`pageStartAfter` are the page's
 * content-box edge in client px on one axis; `ratio` is new scale / old scale.
 */
export function anchorScrollCorrection(pointer, pageStartBefore, pageStartAfter, ratio) {
  if (![pointer, pageStartBefore, pageStartAfter, ratio].every(Number.isFinite) || ratio <= 0) return 0;
  const wanted = pointer - (pointer - pageStartBefore) * ratio;
  return pageStartAfter - wanted;
}

function contentBoxStart(div) {
  if (typeof div?.getBoundingClientRect !== 'function') return null;
  const rect = div.getBoundingClientRect();
  return { left: rect.left + (Number(div.clientLeft) || 0), top: rect.top + (Number(div.clientTop) || 0) };
}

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
  let alignFrame = 0;

  // Measures the current page and shifts every page by the same sub-pixel amount so its canvas
  // starts on a whole device pixel. One offset per document: specs have uniform page widths;
  // a mixed-size document aligns its current page.
  function alignPagesToDevicePixels() {
    alignFrame = 0;
    const div = pdfViewer.pdfDocument ? pdfViewer.getPageView(pdfViewer.currentPageNumber - 1)?.div : null;
    if (!div || typeof div.getBoundingClientRect !== 'function' || !viewer?.style?.setProperty) return;
    const applied = parseFloat(viewer.style.getPropertyValue(PAGE_ALIGN_PROPERTY)) || 0;
    // Align the content box (where the canvas and text layer sit), not the border box: pdf.js's
    // 9px page border is 11.25 device px at 125% scaling.
    const border = parseFloat(globalThis.getComputedStyle?.(div)?.borderLeftWidth) || 0;
    const unshiftedLeft = div.getBoundingClientRect().left + border - applied;
    const offset = deviceAlignOffset(unshiftedLeft, globalThis.devicePixelRatio);
    if (Math.abs(offset - applied) > 1e-4) viewer.style.setProperty(PAGE_ALIGN_PROPERTY, `${offset}px`);
  }

  function scheduleAlign() {
    if (alignFrame) return;
    const schedule = typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame : (cb) => setTimeout(cb, 0);
    alignFrame = schedule(alignPagesToDevicePixels) || 1;
  }
  for (const name of ['pagesinit', 'scalechanging', 'pagechanging']) eventBus.on(name, scheduleAlign);
  globalThis.addEventListener?.('resize', scheduleAlign);

  // pdf.js only tracks container height on resize; refit preset zooms (fit width)
  // and re-render newly exposed pages, as pdf.js's own app does on window resize.
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (!pdfViewer.pdfDocument) return;
      const value = pdfViewer.currentScaleValue;
      if (PRESET_SCALES.has(value)) pdfViewer.currentScaleValue = value;
      pdfViewer.update();
      scheduleAlign();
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
      // Each getDocument spawns its own PDFWorker; only destroy() frees it.
      await Promise.resolve(task.destroy()).catch(() => {});
      throw isCurrent() ? error : abortError();
    }
    if (!isCurrent()) throw abortError();
    pdfDocument = doc;
    await waitForPagesInit(doc, isCurrent);
    pdfViewer.currentScaleValue = opts.scale ?? 'page-width';
    const page = opts.page;
    if (Number.isInteger(page) && page > 1 && page <= doc.numPages) {
      pdfViewer.currentPageNumber = page;
    } else {
      // pdf.js lands with the first page's top edge flush; show the gap above it instead.
      container.scrollTop = 0;
      pdfViewer.update();
    }
    return { numPages: doc.numPages };
  }

  // The page under client y (the gaps between pages don't scale, so the anchor must use that page),
  // looked for around the current page; the current page when none contains it.
  function pageDivAt(clientY) {
    const current = pdfViewer.currentPageNumber - 1;
    const last = Math.min(pdfViewer.pagesCount - 1, current + 3);
    for (let index = Math.max(0, current - 1); index <= last; index++) {
      const div = pdfViewer.getPageView(index)?.div;
      if (typeof div?.getBoundingClientRect !== 'function') continue;
      const rect = div.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) return div;
    }
    return pdfViewer.getPageView(current)?.div || null;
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
        const page = pageDivAt(origin[1]);
        const before = contentBoxStart(page);
        const previousScale = pdfViewer.currentScale;
        pdfViewer.updateScale({
          scaleFactor: value / previousScale,
          origin: [origin[0] - rect.left + left, origin[1] - rect.top + top],
          drawingDelay: ZOOM_DRAWING_DELAY_MS,
        });
        // pdf.js rounds the new scale, so the ratio comes from the scale it actually applied.
        const after = before ? contentBoxStart(page) : null;
        if (after) {
          const ratio = pdfViewer.currentScale / previousScale;
          const dx = anchorScrollCorrection(origin[0], before.left, after.left, ratio);
          const dy = anchorScrollCorrection(origin[1], before.top, after.top, ratio);
          if (Math.abs(dx) >= 0.5) container.scrollLeft += dx;
          if (Math.abs(dy) >= 0.5) container.scrollTop += dy;
        }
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
