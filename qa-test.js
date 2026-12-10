const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const JSZip = require('jszip');
const XLSX = require('xlsx');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { TextEncoder, TextDecoder } = require('util');
const { webcrypto } = require('crypto');

async function makePdf(label, pages = 1) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`${label} / page ${i + 1}`, { x: 60, y: 720, size: 18, font });
  }
  return Buffer.from(await doc.save());
}

async function makePackage() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Current Project Specifications Index'],
    ['Spec Number', 'Specification', 'Discipline', 'Rev', 'Date'],
    ['01_23_45_67', 'General requirements', 'General', 'A', '2026-08-01'],
    ['23_11_13_00 (54321)', 'Facility fuel piping', 'Mechanical', '2', '2026-08-02'],
    ['45_99_99_99', 'Missing manufacturing spec', 'Process', '0', '2026-08-03'],
    ['not-a-spec', 'Malformed index row', 'QA', '0', '2026-08-04'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Specifications');
  const workbook = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const repeatedResourcePdf = await makePdf('Repeated source resource');
  const entries = [
    ['Demo/Current Project Specifications Index.xlsx', workbook],
    ['Demo/DIVISION 01 - General Requirements/01_23_45_67 (12345) General.pdf', await makePdf('General requirements', 2)],
    ['Demo/DIVISION 23 - HVAC/23_11_13_00 (54321) r1 Fuel Piping.pdf', await makePdf('Older fuel piping revision')],
    ['Demo/DIVISION 23 - HVAC/23_11_13_00 (99999) r3 Fuel Piping.pdf', await makePdf('Selected highest fuel piping revision')],
    ['Demo/DIVISION 23 - HVAC/23_11_13_00 DAT r99.pdf', await makePdf('DAT must never win')],
    ['Demo/DIVISION 23 - HVAC/23_11_13_00 app r100.pdf', await makePdf('APP must never win')],
    ['Demo/DIVISION 23 - HVAC/23_11_13_00 TBL (54321).pdf', await makePdf('TBL optional table')],
    ['Demo/DIVISION 01 - General Requirements/01_23_45_67 - Package 12345.pdf', await makePdf('Hyphenated filename package')],
    ['Demo/DIVISION 23 - HVAC/Package-54321/23_11_13_00 (54321) Wrapped.pdf', await makePdf('Hyphenated subfolder package')],
    ['Demo/DIVISION 02 - Existing Conditions/02_02_02_02 Extra.pdf', repeatedResourcePdf],
    ['Demo/DIVISION 04 - Masonry/04_04_04_04 Repeated.pdf', repeatedResourcePdf],
    ['Demo/DIVISION 03 - Concrete/Read Me First.pdf', await makePdf('Uncoded extra')],
  ].map(([path, bytes]) => ({ path, bytes }));
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.path, entry.bytes);
  return { workbook, entries, zip: await zip.generateAsync({ type: 'nodebuffer' }) };
}

async function waitFor(test, label, timeout = 15000) {
  const started = Date.now();
  while (!test()) {
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function blobBytes(window, blob) {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

// A fake FileSystemFileHandle. `delayMs` makes arrayBuffer() slow, like an online-only OneDrive file.
function fakeFile(window, name, bytes, { delayMs = 0 } = {}) {
  return {
    kind: 'file',
    name,
    async getFile() {
      return {
        name,
        size: bytes.length,
        type: /\.pdf$/i.test(name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        arrayBuffer: async () => {
          if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
          return new window.Uint8Array(bytes).buffer;
        },
      };
    },
  };
}

// Edits a fake folder in place (the app keeps the handle it was given and re-reads it on a rescan).
function fakeFolderEntry(root, relativePath) {
  const parts = relativePath.split('/');
  const name = parts.pop();
  let directory = root;
  for (const part of parts) directory = directory.children.get(part);
  return { directory, name };
}
function putFakeFile(window, root, relativePath, bytes, options) {
  const { directory, name } = fakeFolderEntry(root, relativePath);
  directory.children.set(name, fakeFile(window, name, bytes, options));
}
function removeFakeFile(root, relativePath) {
  const { directory, name } = fakeFolderEntry(root, relativePath);
  if (!directory.children.delete(name)) throw new Error(`Fake folder has no ${relativePath}`);
}

function makeDirectoryHandle(window, entries, rootName = 'Demo') {
  const root = { kind: 'directory', name: rootName, children: new Map() };
  for (const entry of entries) {
    const parts = entry.path.split('/');
    if (parts[0] === rootName) parts.shift();
    let directory = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!directory.children.has(parts[i])) directory.children.set(parts[i], { kind: 'directory', name: parts[i], children: new Map() });
      directory = directory.children.get(parts[i]);
    }
    const name = parts.at(-1);
    directory.children.set(name, fakeFile(window, name, entry.bytes));
  }
  const attachIterator = directory => {
    directory.values = async function* values() { yield* directory.children.values(); };
    for (const child of directory.children.values()) if (child.kind === 'directory') attachIterator(child);
  };
  attachIterator(root);
  return root;
}

(async () => {
  const captured = [];
  const downloadNames = [];
  const errors = [];
  const vc = new VirtualConsole();
  vc.sendTo(console, { omitJSDOMErrors: true });
  vc.on('jsdomError', error => {
    if (!/navigation/i.test(error.message)) errors.push(error);
  });
  vc.on('error', error => errors.push(error));
  const pkg = await makePackage();
  const generalPdfPath = 'Demo/DIVISION 01 - General Requirements/01_23_45_67 (12345) General.pdf';
  const generalLegacyKey = `${generalPdfPath}|${pkg.entries.find(entry => entry.path === generalPdfPath).bytes.length}`;
  const dom = new JSDOM(fs.readFileSync('Spec_Navigator.html', 'utf8'), {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://local.spec-navigator.test/#qa',
    virtualConsole: vc,
    beforeParse(window) {
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.crypto = webcrypto;
      window.URL.createObjectURL = blob => { captured.push(blob); return `blob:test-${captured.length}`; };
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function click() { downloadNames.push(this.download); };
      window.Element.prototype.scrollIntoView = function scrollIntoView() {};
      // jsdom has no matchMedia. This stand-in keeps the defaults the app saw before (dark system theme,
      // wide window) and lets the polish checks flip prefers-reduced-motion and fire its change event.
      window.__qaReducedMotion = { matches:false, listeners:new Set() };
      window.matchMedia = query => {
        const reduced = /prefers-reduced-motion:\s*reduce/.test(query);
        return {
          media:query,
          get matches() { return reduced ? window.__qaReducedMotion.matches : /prefers-color-scheme:\s*dark/.test(query); },
          addEventListener(type, listener) { if (reduced && type === 'change') window.__qaReducedMotion.listeners.add(listener); },
          removeEventListener(type, listener) { window.__qaReducedMotion.listeners.delete(listener); },
        };
      };
      // A v1.0.4 user: zoom was saved relative to fit width (1 = fit) for the first spec, page 3, and one
      // highlight on that page, keyed path|size with rects as page fractions.
      window.localStorage.setItem('spec-navigator-preferences-v1', JSON.stringify({
        viewer:{ pdfPath:generalPdfPath, page:2, zoom:1 },
        highlights:[{ id:'legacy-1', specKey:generalLegacyKey, pageIndex:2, text:'Banana sits nearby', createdAt:1754000000000, rects:[{ x:72 / 612, y:(792 - 709.6) / 792, width:120 / 612, height:12 / 792 }] }],
      }));
    },
  });
  fs.mkdirSync('tmp', { recursive: true });
  fs.writeFileSync('tmp/spec-navigator-qa.zip',pkg.zip);
  Object.defineProperty(dom.window, 'isSecureContext', { configurable: true, value: true });
  dom.window.showDirectoryPicker = async () => makeDirectoryHandle(dom.window, pkg.entries);
  const doc = dom.window.document;
  if (doc.body.dataset.view !== 'welcome') throw new Error(`App did not start on the welcome view: ${doc.body.dataset.view}`);
  if (!doc.getElementById('recentList').textContent.includes('No recent projects')) throw new Error('First-run recent list did not show the empty state');
  if (doc.getElementById('reopenOnLaunch').checked !== true) throw new Error('Reopen last project on launch did not default to on');
  for (const id of ['includeRuleDat','includeRuleApp','includeRuleHyphen','includeRuleTbl']) if (!doc.getElementById(id).closest('#welcomeScreen')) throw new Error(`${id} is not in the welcome checkbox list`);
  for (const removed of ['reopenFolderButton','dropZone','zipButton','folderButton']) if (doc.getElementById(removed)) throw new Error(`Removed start-page control is still present: ${removed}`);
  if (doc.querySelector('footer, .inclusion-card, .requirements, .hero')) throw new Error('Old start-page markup is still present');
  const shortcutEvent = new dom.window.KeyboardEvent('keydown', { key:'o', ctrlKey:true, bubbles:true, cancelable:true });
  const originalPicker = dom.window.showDirectoryPicker;
  let shortcutPickerCalls = 0;
  dom.window.showDirectoryPicker = async () => { shortcutPickerCalls++; throw new dom.window.DOMException('Cancelled', 'AbortError'); };
  doc.dispatchEvent(shortcutEvent);
  await waitFor(() => shortcutPickerCalls === 1, 'Ctrl+O folder picker');
  if (!shortcutEvent.defaultPrevented) throw new Error('Ctrl+O did not prevent the browser default');
  dom.window.showDirectoryPicker = originalPicker;
  // Opening a project goes straight into the viewer, so the pdf.js stand-ins are installed before the first load.
  let fakeScannedText = false;
  const fakePageText = pageNumber => pageNumber === 3 ? 'Needle is first and needle is second. Banana sits nearby. Rod and pRODuce rod.' : pageNumber === 8 ? 'Needle specification text includes banana.' : `page ${pageNumber} ordinary text`;
  const fakePdfDocument = {
    numPages: 12,
    async getPage(pageNumber) {
      return {
        getViewport({ scale }) { return { width: 612 * scale, height: 792 * scale, transform:[scale,0,0,-scale,0,792*scale] }; },
        getTextContent() { return Promise.resolve({ items: fakeScannedText ? [] : [{ str: fakePageText(pageNumber), width:420, height:12, transform:[12,0,0,12,72,700] }] }); },
      };
    },
  };
  let activePdfDocuments = 0;
  let maxActivePdfDocuments = 0;
  const trackDocumentOpened = () => { activePdfDocuments++; maxActivePdfDocuments = Math.max(maxActivePdfDocuments, activePdfDocuments); };
  dom.window.pdfjsLib = {
    GlobalWorkerOptions: {},
    Util: { transform(a,b) { return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]]; } },
    getDocument() {
      trackDocumentOpened();
      let destroyed = false;
      return { promise: Promise.resolve(fakePdfDocument), destroy() { if (!destroyed) { destroyed = true; activePdfDocuments--; } return Promise.resolve(); } };
    },
  };
  // Fake ViewerHost: pdf.js PDFViewer cannot lay out pages in jsdom, so the app's test seam swaps
  // in this stand-in. It keeps numPages/currentPage/scale, logs open/close/setScale, and builds
  // twelve pdf.js-shaped .page divs with text-layer spans.
  const fakeHost = { created:[], calls:[], failNextOpen:false };
  dom.window.__SPEC_NAVIGATOR_VIEWER_HOST_FACTORY__ = options => {
    fakeHost.created.push(options);
    const listeners = new Map();
    const emit = (name, event) => { for (const cb of [...(listeners.get(name) || [])]) cb(event); };
    fakeHost.emit = emit;
    let pdfDocument = null;
    let currentPage = 0;
    let scale = 1;
    const pageViewport = () => ({
      width:612 * scale, height:792 * scale, scale,
      transform:[scale,0,0,-scale,0,792 * scale],
      convertToViewportRectangle(r) { return [r[0] * scale, (792 - r[1]) * scale, r[2] * scale, (792 - r[3]) * scale]; },
      convertToPdfPoint(x, y) { return [x / scale, 792 - y / scale]; },
    });
    const host = {
      async open(bytes, opts = {}) {
        fakeHost.calls.push({ type:'open', bytes, opts });
        await Promise.resolve();
        if (fakeHost.failNextOpen) { fakeHost.failNextOpen = false; throw new Error('Invalid PDF structure'); }
        trackDocumentOpened();
        pdfDocument = fakePdfDocument;
        scale = typeof opts.scale === 'number' ? opts.scale : 1;
        const pages = Array.from({ length:fakePdfDocument.numPages }, (_, index) => {
          const page = dom.window.document.createElement('div');
          page.className = 'page';
          page.dataset.pageNumber = String(index + 1);
          const textLayer = dom.window.document.createElement('div');
          textLayer.className = 'textLayer';
          const span = dom.window.document.createElement('span');
          span.textContent = fakePageText(index + 1);
          textLayer.appendChild(span);
          page.appendChild(textLayer);
          return page;
        });
        options.viewer.replaceChildren(...pages);
        currentPage = Number.isInteger(opts.page) && opts.page >= 1 && opts.page <= fakePdfDocument.numPages ? opts.page : 1;
        emit('scalechanging', { scale, presetValue: typeof opts.scale === 'string' ? opts.scale : undefined });
        emit('pagechanging', { pageNumber: currentPage });
        return { numPages: fakePdfDocument.numPages };
      },
      async close() {
        fakeHost.calls.push({ type:'close' });
        if (pdfDocument) activePdfDocuments--;
        pdfDocument = null;
        currentPage = 0;
        options.viewer.replaceChildren();
      },
      get pdfDocument() { return pdfDocument; },
      get numPages() { return pdfDocument ? pdfDocument.numPages : 0; },
      get currentPage() { return currentPage; },
      set currentPage(value) {
        if (!pdfDocument || !Number.isInteger(value) || value < 1 || value > pdfDocument.numPages) return;
        currentPage = value;
        emit('pagechanging', { pageNumber: value });
      },
      get scale() { return scale; },
      setScale(value, origin) {
        fakeHost.calls.push({ type:'setScale', value, origin });
        if (!pdfDocument) return;
        scale = typeof value === 'number' ? value : 1;
        emit('scalechanging', { scale, presetValue: typeof value === 'string' ? value : undefined });
      },
      pageElement(index) { return pdfDocument ? options.viewer.querySelector(`.page[data-page-number="${index + 1}"]`) : null; },
      pageTextLayer(index) { return host.pageElement(index)?.querySelector('.textLayer') || null; },
      pageViewport(index) { return host.pageElement(index) ? pageViewport() : null; },
      on(name, cb) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(cb);
        return () => listeners.get(name).delete(cb);
      },
    };
    return host;
  };
  const clipboardWrites = [];
  Object.defineProperty(dom.window.navigator, 'clipboard', { configurable:true, value:{ writeText:async text => { clipboardWrites.push(text); } } });
  const hostCalls = type => fakeHost.calls.filter(call => call.type === type);
  const keydown = (target, init) => {
    const event = new dom.window.KeyboardEvent('keydown', { bubbles:true, cancelable:true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  doc.getElementById('openFolderAction').click();
  await waitFor(() => doc.body.dataset.view === 'viewer' && doc.getElementById('viewerPageCount').textContent === '12', 'folder picker opens straight into the viewer');
  await waitFor(() => doc.querySelectorAll('#recentList [data-project-id]').length === 1, 'recent project row');
  const recentRow = doc.querySelector('#recentList [data-project-id]');
  if (!recentRow.textContent.includes('5 specs') || !recentRow.textContent.includes('Demo')) throw new Error(`Recent project row is incomplete: ${recentRow.textContent}`);
  if (doc.getElementById('windowClose')) throw new Error('Browser build rendered window controls');
  if (doc.querySelector('[data-tauri-drag-region]')) throw new Error('Browser build set a drag region');
  if (doc.title !== 'Demo \u2014 Spec Navigator') throw new Error(`Unexpected window title after load: ${doc.title}`);
  const firstProjectId = recentRow.dataset.projectId;
  const storedPreferences = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1'));
  if (storedPreferences.recentProjects?.[0]?.projectId !== firstProjectId || storedPreferences.recentProjects[0].sourceType !== 'folder') throw new Error('Recent project was not persisted in preferences');
  if (!dom.window.SpecNav || typeof dom.window.SpecNav.formatSpecNumber !== 'function') throw new Error('SpecNav modules were not bundled');
  const qa = dom.window.__SPEC_NAVIGATOR_QA__;
  // Stylesheet rules and keyframes from the CSSOM (jsdom has no layout or animation), for the §5.8 polish checks.
  const styleRules = [];
  // Splits a selector list on top-level commas (not the ones inside :where(…) or :not(…)).
  const splitSelectorList = text => {
    const parts = [];
    let depth = 0;
    let current = '';
    for (const char of text) {
      if (char === '(') depth++;
      else if (char === ')') depth--;
      if (char === ',' && !depth) { parts.push(current.trim()); current = ''; } else current += char;
    }
    parts.push(current.trim());
    return parts;
  };
  const keyframes = new Map();
  const collectRules = (list, conditions) => {
    for (const rule of list) {
      if (rule.constructor.name === 'CSSKeyframesRule') keyframes.set(rule.name, [...rule.cssRules].map(frame => ({ key:frame.keyText, style:frame.style })));
      else if (rule.selectorText) styleRules.push({ selectors:splitSelectorList(rule.selectorText), style:rule.style, conditions });
      else if (rule.cssRules) collectRules(rule.cssRules, [...conditions, rule.conditionText || rule.media?.mediaText || '']);
    }
  };
  for (const sheet of doc.styleSheets) collectRules(sheet.cssRules, []);
  const cssValue = (selector, property, condition = null) => {
    const matches = styleRules.filter(entry => entry.selectors.includes(selector) && entry.style.getPropertyValue(property) && (condition === null ? !entry.conditions.length : entry.conditions.some(text => text.includes(condition))));
    return matches.at(-1)?.style.getPropertyValue(property).trim() || '';
  };
  const animationEnd = (target, name) => {
    const event = new dom.window.Event('animationend', { bubbles:true });
    Object.defineProperty(event, 'animationName', { value:name });
    target.dispatchEvent(event);
  };
  if (qa.parseFilenameRevision('Spec R12 final.pdf') !== 12 || qa.parseFilenameRevision('Spec without revision.pdf') !== null) throw new Error('Filename r# parsing failed');
  if (!qa.hasDatOrApp('SPEC_DAT_R99.PDF') || !qa.hasDatOrApp('spec_app_r100.pdf') || qa.hasDatOrApp('spec update.pdf') || !qa.hasOptionalMarker('23_11 TBL table.pdf','TBL')) throw new Error('Optional filename marker detection failed');
  if (dom.window.document.body.dataset.view !== 'viewer') throw new Error(`Opening the viewer did not switch the view: ${dom.window.document.body.dataset.view}`);
  if (dom.window.document.getElementById('viewerDialog')) throw new Error('The modal viewer dialog shell is still present');
  if (!dom.window.document.querySelector('main#viewerApp')) throw new Error('The viewer is not hosted in main#viewerApp');
  await waitFor(() => dom.window.document.getElementById('viewerPageCount').textContent === '12', 'viewer document page count');
  if (fakeHost.created.length !== 1) throw new Error(`Expected one viewer host, got ${fakeHost.created.length}`);
  if (fakeHost.created[0].maxCanvasPixels !== 33554432) throw new Error(`Viewer host canvas cap is wrong: ${fakeHost.created[0].maxCanvasPixels}`);
  if (fakeHost.created[0].container !== dom.window.document.getElementById('viewerViewport') || fakeHost.created[0].viewer !== dom.window.document.getElementById('viewerPages')) throw new Error('Viewer host was not given #viewerViewport and #viewerPages');
  if (!dom.window.document.getElementById('viewerPages').classList.contains('pdfViewer')) throw new Error('The pdf.js viewer element is missing the pdfViewer class');
  if (hostCalls('open').length !== 1 || Object.prototype.toString.call(hostCalls('open')[0].bytes) !== '[object Uint8Array]') throw new Error(`Opening the viewer did not call open once with a Uint8Array: ${JSON.stringify(fakeHost.calls.map(call => call.type))}`);
  if (hostCalls('open')[0].opts.page !== 3) throw new Error(`Session restore did not reopen the saved page: ${JSON.stringify(hostCalls('open')[0].opts)}`);
  if (hostCalls('open')[0].opts.scale !== 'page-width') throw new Error(`A legacy v1.0.4 zoom was not ignored on the first open after upgrade: ${JSON.stringify(hostCalls('open')[0].opts)}`);
  if (activePdfDocuments !== 1) throw new Error(`Expected exactly one open PDF document, got ${activePdfDocuments}`);
  // v1.0.4 highlight migration (Review Focus 4): yellow, keyed to project + spec number, drawn on page 3.
  await waitFor(() => doc.querySelectorAll('.user-hl').length === 1, 'migrated v1.0.4 highlight');
  const migratedNode = doc.querySelector('.user-hl');
  const migratedLayer = migratedNode.parentElement;
  const page3 = doc.querySelector('.page[data-page-number="3"]');
  if (migratedLayer.className !== 'user-hl-layer' || migratedLayer.parentElement !== page3 || migratedLayer.nextElementSibling !== page3.querySelector('.textLayer')) throw new Error('The highlight layer is not on page 3 just below the text layer');
  if (migratedNode.style.backgroundColor !== 'rgb(255, 228, 92)' || migratedNode.dataset.color !== 'yellow') throw new Error(`Migrated highlight is not #FFE45C: ${migratedNode.style.backgroundColor}`);
  const migratedLayerStyle = dom.window.getComputedStyle(migratedLayer);
  if (migratedLayerStyle.getPropertyValue('mix-blend-mode') !== 'multiply' || migratedLayerStyle.pointerEvents !== 'none' || migratedLayerStyle.position !== 'absolute') throw new Error('The highlight layer does not multiply onto the page without taking pointer events');
  const nearly = (a, b) => Math.abs(a - b) < 1e-6;
  if (!nearly(parseFloat(migratedNode.style.left), 72 / 612 * 100) || !nearly(parseFloat(migratedNode.style.top), (792 - 709.6) / 792 * 100) || !nearly(parseFloat(migratedNode.style.width), 120 / 612 * 100)) throw new Error(`Migrated highlight moved: ${migratedNode.style.cssText}`);
  const upgradedPreferences = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1'));
  if ('highlights' in upgradedPreferences) throw new Error('The old preferences.highlights entry was not removed after migration');
  const storedHighlights = JSON.parse(dom.window.localStorage.getItem('spec-navigator-highlights-v2'));
  const migratedMark = storedHighlights?.[0];
  if (storedHighlights?.length !== 1 || migratedMark.id !== 'legacy-1' || migratedMark.projectId !== firstProjectId || migratedMark.specNumber !== '01_23_45_67' || migratedMark.color !== 'yellow' || migratedMark.fileKey !== generalLegacyKey || migratedMark.pageIndex !== 2 || migratedMark.pageFractions || migratedMark.unplaced) throw new Error(`Migrated highlight is wrong: ${JSON.stringify(storedHighlights)}`);
  const migratedRect = migratedMark.rects[0];
  if (migratedMark.rects.length !== 1 || !nearly(migratedRect.x, 72) || !nearly(migratedRect.y, 697.6) || !nearly(migratedRect.width, 120) || !nearly(migratedRect.height, 12)) throw new Error(`Migrated rects were not converted to PDF points: ${JSON.stringify(migratedMark.rects)}`);
  if (doc.getElementById('statusNotice').textContent !== '') throw new Error('A placed migrated highlight raised a status notice');
  const fractionalTransforms = [...dom.window.document.querySelectorAll('#viewerViewport *')].filter(node => /translateX\(-50%\)/.test(node.style?.transform || ''));
  if (fractionalTransforms.length) throw new Error('Viewer pages carry a translateX(-50%) sub-pixel transform');
  for (const id of ['viewerDocSearch','viewerFindStatus','viewerFindPrev','viewerFindNext','findScope','findOptionsToggle','viewerSearchSummary','findClose']) if (!doc.getElementById(id)?.closest('#findBar')) throw new Error(`${id} is not in the find bar`);
  const findBarOrder = ['viewerDocSearch','viewerFindStatus','viewerFindPrev','viewerFindNext','findScope','viewerSearchSummary','findClose'].map(id => doc.getElementById(id));
  if (findBarOrder.some((node,index) => index && !(findBarOrder[index - 1].compareDocumentPosition(node) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING))) throw new Error('Find bar items are not in mockup order');
  if (!doc.getElementById('findBar').closest('.viewer-document-area')) throw new Error('The find bar does not float over the document area');
  for (const id of ['viewerWordModeAnywhere','viewerWordModeStandalone']) if (!doc.getElementById(id)?.closest('#findOptions')) throw new Error(`${id} is not in the find options popover`);
  if (!doc.getElementById('searchProgress')?.closest('#appBar') || !doc.getElementById('searchProgress').hidden) throw new Error('The search progress line is missing from the bar or visible while idle');
  for (const removed of ['viewerFindRow','viewerSearchAll','viewerFind']) if (doc.getElementById(removed)) throw new Error(`Removed find control is still present: ${removed}`);
  for (const removed of ['viewerScopePanel','viewerScopeButton','viewerNavToggle','viewerReviewPackage','viewerThemeToggle','viewerClose']) if (doc.getElementById(removed)) throw new Error(`Removed viewer control is still present: ${removed}`);
  if (doc.querySelector('.viewer-meta-info, .viewer-topbar')) throw new Error('Old viewer toolbar markup is still present');
  for (const id of ['sidebarToggle','projectSwitcher','viewerPrevSpec','viewerNextSpec','viewerCurrentSpec','viewerCurrentTitle','viewerHighlightTool','viewerZoomOut','viewerZoomMenu','viewerZoomIn','viewerPageInput','viewerPageCount','findToggle','moreMenuButton']) if (!doc.getElementById(id)?.closest('#appBar')) throw new Error(`${id} is not in the merged window bar`);
  const barOrder = ['sidebarToggle','projectSwitcher','viewerPrevSpec','viewerCurrentTitle','viewerNextSpec','viewerHighlightTool','viewerZoomOut','viewerPageInput','findToggle','moreMenuButton'].map(id => doc.getElementById(id));
  if (barOrder.some((node,index) => index && !(barOrder[index - 1].compareDocumentPosition(node) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING))) throw new Error('Merged bar items are not in mockup order');
  if (qa.findOccurrencesForTest('Rod and pRODuce rod.','rod','anywhere').length !== 3 || qa.findOccurrencesForTest('Rod and pRODuce rod.','rod','standalone').length !== 2) throw new Error('Standalone word matching did not exclude terms embedded in longer words');
  if (!dom.window.document.getElementById('viewerScrollRail') || dom.window.document.getElementById('viewerScrollRail').getAttribute('role') !== 'scrollbar') throw new Error('Always-visible document scroll rail is missing');
  const barIconHeights = [...doc.querySelectorAll('#appBar .bar-icon')].map(button => dom.window.getComputedStyle(button).height);
  if (barIconHeights.length < 6 || new Set(barIconHeights).size !== 1 || barIconHeights[0] !== '30px') throw new Error(`Merged bar icon buttons are not a uniform 30px: ${barIconHeights.join(',')}`);

  // Project panel (§5.4) replaces the post-load dashboard: a right sheet opened from Project details… or the status bar path.
  for (const removed of ['workspace','statIndex','statMatched','statExtra','statMissing','statSkipped','divisionList','matchSearch','openViewerButton','packageStatus','progressLabel','exceptionsButton','newPackageButton']) if (doc.getElementById(removed)) throw new Error(`Removed dashboard element is still present: ${removed}`);
  const projectPanel = doc.getElementById('projectPanel');
  const projectCountValues = () => [...doc.querySelectorAll('#projectCounts [data-count]')].map(node => node.textContent).join(',');
  const readBlobText = blob => new Promise((resolve, reject) => {
    const reader = new dom.window.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  if (!projectPanel.hidden) throw new Error('The Project panel should start closed');
  doc.getElementById('projectSwitcher').click();
  const detailsItem = doc.querySelector('#projectMenu [data-project-action="details"]');
  if (detailsItem.hasAttribute('aria-disabled')) throw new Error('Project details… is still disabled');
  detailsItem.click();
  if (projectPanel.hidden || !doc.getElementById('projectMenu').hidden || !projectPanel.contains(doc.activeElement)) throw new Error('Project details… did not open the Project panel with focus inside it');
  for (const id of ['projectSource','projectSourceType','projectSyncState','projectLastScanned','rescanNow','projectCounts','projectRemoved','reviewReconciliation','exportManifestButton','openBuildPdf','changeSource']) if (!doc.getElementById(id)?.closest('#projectPanel')) throw new Error(`${id} is not in the Project panel`);
  if (projectCountValues() !== '4,2,3,2,6') throw new Error(`Unexpected reconciliation counts: ${projectCountValues()}`);
  for (const label of ['Index rows','Matched','Folder only','Index rows not found','Rule-excluded']) if (!doc.getElementById('projectCounts').textContent.includes(label)) throw new Error(`Project counts are missing ${label}`);
  if (doc.getElementById('projectSource').textContent !== 'Demo' || doc.getElementById('projectSourceType').textContent !== 'Folder' || doc.getElementById('projectSyncState').textContent !== 'Synced' || doc.getElementById('projectLastScanned').textContent !== 'Just now') throw new Error(`Project source details are wrong: ${doc.getElementById('projectSource').textContent} / ${doc.getElementById('projectSourceType').textContent} / ${doc.getElementById('projectSyncState').textContent} / ${doc.getElementById('projectLastScanned').textContent}`);
  if (doc.getElementById('rescanNow').disabled || doc.getElementById('changeSource').disabled || doc.getElementById('openBuildPdf').disabled || doc.getElementById('exportManifestButton').disabled || doc.getElementById('reviewReconciliation').disabled) throw new Error('A Project panel action is disabled for a loaded folder project');
  if (!doc.getElementById('projectRemoved').hidden || doc.getElementById('projectRemoved').textContent) throw new Error('The removed-specs line should stay empty after the first scan of a project');
  const firstSyncRecord = JSON.parse(dom.window.localStorage.getItem('spec-navigator-projects-v2'))?.[firstProjectId];
  if (!firstSyncRecord || Object.keys(firstSyncRecord.snapshot).length !== 5 || firstSyncRecord.unseen.length || !(firstSyncRecord.lastScannedAt > 0)) throw new Error(`The first scan did not store a 5-spec snapshot with nothing unseen: ${JSON.stringify(firstSyncRecord)}`);
  if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || doc.getElementById('statusNotice').textContent.includes('updated')) throw new Error('The first scan of a project flagged specs as updated');
  if (!projectPanel.textContent.includes('For a OneDrive or SharePoint folder, right-click it in File Explorer and choose Always keep on this device.')) throw new Error('The Project panel is missing the OneDrive help note');
  const welcomeRuleIds = ['includeRuleDat','includeRuleApp','includeRuleHyphen','includeRuleTbl'];
  const panelRuleIds = ['panelRuleDat','panelRuleApp','panelRuleHyphen','panelRuleTbl'];
  panelRuleIds.forEach((id, index) => {
    const input = doc.getElementById(id);
    if (!input?.closest('#projectPanel') || input.dataset.inclusionRule !== doc.getElementById(welcomeRuleIds[index]).dataset.inclusionRule || input.checked) throw new Error(`${id} is not an unchecked Project panel copy of ${welcomeRuleIds[index]}`);
  });
  const setPanelRules = checked => {
    for (const id of panelRuleIds) {
      const input = doc.getElementById(id);
      input.checked = checked;
      input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
    }
  };
  // An optional-file change rescans in place: no host close/reopen, and the find bar keeps its results.
  doc.getElementById('findToggle').click();
  const ruleFindInput = doc.getElementById('viewerDocSearch');
  ruleFindInput.value = 'needle';
  keydown(ruleFindInput, { key:'Enter' });
  await waitFor(() => doc.getElementById('viewerFindStatus').textContent === '1 of 3', 'find results before an optional-file change');
  const closesBeforeRules = hostCalls('close').length;
  const opensBeforeRules = hostCalls('open').length;
  setPanelRules(true);
  if (hostCalls('close').length !== closesBeforeRules || hostCalls('open').length !== opensBeforeRules) throw new Error('An optional-file change closed or reopened the viewer');
  if (doc.getElementById('findBar').hidden || qa.viewerSnapshot().textMatches.length !== 3 || doc.getElementById('viewerFindStatus').textContent !== '1 of 3' || ruleFindInput.value !== 'needle') throw new Error(`An optional-file change dropped the find bar or its results: ${doc.getElementById('viewerFindStatus').textContent}`);
  if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || doc.getElementById('statusNotice').textContent.includes('updated')) throw new Error('An optional-file change flagged specs as updated');
  if (projectCountValues() !== '4,2,8,2,1') throw new Error(`Selected optional files were not included with duplicates preserved: ${projectCountValues()}`);
  if (doc.body.dataset.view !== 'viewer' || projectPanel.hidden) throw new Error('An optional-file change in the Project panel left the viewer or closed the panel');
  if (!welcomeRuleIds.every(id => doc.getElementById(id).checked)) throw new Error('The welcome checkboxes did not follow the Project panel');
  if (qa.viewerSnapshot().items !== 10 || doc.getElementById('filterCount').textContent !== '10 / 10' || doc.getElementById('statusCount').textContent !== '10 specs') throw new Error(`The rescan did not update the sidebar: ${doc.getElementById('filterCount').textContent}`);
  setPanelRules(false);
  if (projectCountValues() !== '4,2,3,2,6') throw new Error(`Default optional exclusions were not restored: ${projectCountValues()}`);
  if (welcomeRuleIds.some(id => doc.getElementById(id).checked) || doc.getElementById('filterCount').textContent !== '5 / 5') throw new Error('Clearing the panel checkboxes did not restore the welcome checkboxes and the sidebar');
  if (qa.viewerSnapshot().selectedIndex !== 0 || qa.viewerSnapshot().pages !== 12 || hostCalls('close').length !== closesBeforeRules || hostCalls('open').length !== opensBeforeRules) throw new Error('The open spec did not stay open through optional-file rescans');
  if (qa.viewerSnapshot().textMatches.length !== 3 || doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || !doc.getElementById('specChangedBanner').hidden) throw new Error('Optional-file rescans lost the find results, flagged a spec or raised the changed-spec banner');
  ruleFindInput.value = '';
  ruleFindInput.dispatchEvent(new dom.window.Event('search', { bubbles:true }));
  doc.getElementById('findClose').click();

  doc.getElementById('openBuildPdf').click();
  const buildDialog = doc.getElementById('buildPdfDialog');
  if (!buildDialog.open) throw new Error('Build combined PDF… did not open #buildPdfDialog');
  for (const id of ['projectTitle','outputName','buildButton']) if (!doc.getElementById(id)?.closest('#buildPdfDialog')) throw new Error(`${id} is not in the build dialog`);
  if (doc.getElementById('projectTitle').value !== 'Demo Project Specifications' || doc.getElementById('outputName').value !== 'Demo_Project_Specifications.pdf') throw new Error('The build dialog did not prefill the title and filename');
  const buildDownloadsBefore = captured.length;
  doc.getElementById('buildButton').click();
  await waitFor(() => captured.length === buildDownloadsBefore + 1, 'PDF download', 30000);
  const outputBytes = await blobBytes(dom.window, captured[buildDownloadsBefore]);
  fs.mkdirSync('tmp/pdfs', { recursive: true });
  fs.writeFileSync('tmp/pdfs/spec-navigator-qa.pdf', outputBytes);
  if (downloadNames.at(-1) !== 'Demo_Project_Specifications.pdf') throw new Error(`Combined PDF used the wrong filename: ${downloadNames.at(-1)}`);
  const output = await PDFDocument.load(outputBytes);
  if (output.getPageCount() !== 7) throw new Error(`Expected 7 output pages, got ${output.getPageCount()}`);
  const annots = output.getPage(0).node.Annots();
  if (!annots || annots.size() !== 5) throw new Error(`Expected 5 clickable TOC annotations, got ${annots?.size() || 0}`);
  const { PDFDict, PDFArray, PDFName } = require('pdf-lib');
  const tocRef = output.getPage(0).ref.tag;
  const backlinkYs = new Set();
  for (let pageIndex = 1; pageIndex < output.getPageCount(); pageIndex++) {
    const pageAnnots = output.getPage(pageIndex).node.Annots();
    if (!pageAnnots || pageAnnots.size() !== 1) throw new Error(`Expected one TOC backlink on source page ${pageIndex + 1}`);
    const annotation = output.context.lookup(pageAnnots.get(0), PDFDict);
    const destination = annotation.lookup(PDFName.of('Dest'), PDFArray);
    if (destination.get(0).tag !== tocRef || destination.get(1).toString() !== '/XYZ') throw new Error(`Source page ${pageIndex + 1} backlink does not target the exact TOC location`);
    backlinkYs.add(destination.get(3).toString());
  }
  if (backlinkYs.size !== 5) throw new Error(`Expected five distinct TOC row return targets, got ${backlinkYs.size}`);
  await waitFor(() => doc.getElementById('buildButton').disabled === false, 'PDF build cleanup');
  const buildStatus = doc.getElementById('buildStatus').textContent;
  if (!buildStatus.includes('duplicate streams') || /\b0 duplicate streams/.test(buildStatus)) throw new Error(`Lossless duplicate resource removal did not activate: ${buildStatus}`);
  doc.getElementById('buildPdfClose').click();
  if (buildDialog.open) throw new Error('The build dialog did not close');

  const auditDownloadsBefore = captured.length;
  doc.getElementById('exportManifestButton').click();
  await waitFor(() => captured.length === auditDownloadsBefore + 1, 'audit CSV download');
  const auditCsv = await readBlobText(captured[auditDownloadsBefore]);
  for (const status of ['Index matched','Folder only','Index not found','Hyphenated building file','Data sheet (DAT)','Appendix (APP)','Table (TBL)','Superseded revision']) {
    if (!auditCsv.includes(status)) throw new Error(`Audit CSV is missing status: ${status}`);
  }
  if (downloadNames.at(-1) !== 'Spec_Navigator_Full_Audit.csv') throw new Error(`Audit export used the wrong filename: ${downloadNames.at(-1)}`);
  const auditLine = fragment => auditCsv.split('\r\n').find(line => line.includes(fragment)) || '';
  if (!auditLine('r3 Fuel Piping').startsWith('"Index matched","Yes"') || !auditLine('r1 Fuel Piping').includes('Superseded revision') || !auditLine('DAT r99').includes('"No"')) throw new Error('Highest-revision selection or optional-file exclusion failed in the audit CSV');

  doc.getElementById('reviewReconciliation').click();
  const auditDialog = doc.getElementById('exceptionsDialog');
  const auditRows = () => doc.querySelectorAll('#exceptionBody .exception-row').length;
  if (!auditDialog.open || doc.getElementById('missingTab').getAttribute('aria-selected') !== 'true' || auditRows() !== 2) throw new Error('Review reconciliation… did not open the audit dialog on the Index not found tab');
  if (['missingBadge','extraBadge','skippedBadge'].map(id => doc.getElementById(id).textContent).join(',') !== '2,3,6') throw new Error('Audit dialog tab badges are wrong');
  doc.getElementById('extraTab').click();
  if (doc.getElementById('extraTab').getAttribute('aria-selected') !== 'true' || auditRows() !== 3) throw new Error('The Folder only tab did not list three files');
  doc.getElementById('skippedTab').click();
  if (doc.getElementById('skippedTab').getAttribute('aria-selected') !== 'true' || auditRows() !== 6) throw new Error('The Rule-excluded tab did not list six files');
  for (const reason of ['Hyphenated building file','Data sheet (DAT)','Appendix (APP)','Table (TBL)','Superseded revision']) if (!doc.getElementById('exceptionBody').textContent.includes(reason)) throw new Error(`The Rule-excluded tab is missing ${reason}`);
  const auditNumbers = () => [...doc.querySelectorAll('#exceptionBody .exception-row .mono')].map(node => node.textContent);
  for (const tab of ['skippedTab','extraTab','missingTab']) {
    doc.getElementById(tab).click();
    if (auditNumbers().some(text => /\d_\d/.test(text)) || !auditNumbers().some(text => /^\d\d \d\d \d\d \d\d/.test(text))) throw new Error(`Audit dialog spec numbers are not spaced on ${tab}: ${auditNumbers().join(' | ')}`);
  }
  doc.getElementById('skippedTab').click();
  const tabCsvBefore = captured.length;
  doc.getElementById('exportCsv').click();
  await waitFor(() => captured.length === tabCsvBefore + 1, 'audit tab CSV download');
  if (downloadNames.at(-1) !== 'Rule_Excluded_PDFs.csv') throw new Error(`Audit tab export used the wrong filename: ${downloadNames.at(-1)}`);
  doc.getElementById('doneDialog').click();
  if (auditDialog.open) throw new Error('Done did not close the audit dialog');
  if (projectPanel.hidden) throw new Error('Using the panel dialogs closed the Project panel');
  keydown(doc, { key:'Escape' });
  if (!projectPanel.hidden || doc.body.dataset.view !== 'viewer' || doc.activeElement !== doc.getElementById('projectSwitcher')) throw new Error(`Escape did not close only the Project panel and return focus to the project switcher: ${doc.activeElement?.id}`);
  const statusPathButton = doc.getElementById('statusPath');
  statusPathButton.click();
  if (projectPanel.hidden || !projectPanel.contains(doc.activeElement)) throw new Error('Clicking the status bar path did not open the Project panel');
  doc.getElementById('viewerViewport').dispatchEvent(new dom.window.Event('pointerdown', { bubbles:true }));
  if (!projectPanel.hidden) throw new Error('Pointerdown outside did not close the Project panel');
  statusPathButton.click();
  doc.getElementById('projectPanelClose').click();
  if (!projectPanel.hidden || doc.activeElement !== statusPathButton) throw new Error('The panel × did not close it and return focus to the status bar path');
  if (qa.compareVersions('1.1.0','1.0.9') !== 1 || qa.compareVersions('1.0.0','1.0.0') !== 0 || qa.compareVersions('0.9.9','1.0.0') !== -1) throw new Error('Semantic version comparison failed');
  let foreignUpdateRejected = false;
  try { qa.normalizeUpdateManifest({version:'9.0.0',downloadUrl:'https://example.com/Spec_Navigator.html'}); } catch { foreignUpdateRejected = true; }
  if (!foreignUpdateRejected) throw new Error('Update manifest accepted an untrusted download host');
  const fakePackagedApp = `<!doctype html><html><head><title>Spec Navigator v1.1.0</title></head><body>${'updated application '.repeat(7000)}</body></html>`;
  dom.window.fetch = async url => {
    if (!String(url).startsWith('https://raw.githubusercontent.com/noahfgarrett/Spec-Navigator/')) throw new Error(`Unexpected update URL: ${url}`);
    return { ok:true, status:200, arrayBuffer:async () => new TextEncoder().encode(fakePackagedApp).buffer };
  };
  qa.setUpdateInfoForTest({
    version:'1.1.0', publishedAt:'2026-08-13T12:00:00Z', filename:'Spec_Navigator_v1.1.0.html',
    downloadUrl:'https://raw.githubusercontent.com/noahfgarrett/Spec-Navigator/main/Spec_Navigator_v1.1.0.html',
    notes:['Scoped search polish','Faster update downloads']
  });
  const updateDownloadsBefore = captured.length;
  await qa.openUpdateDialogForTest('update');
  if (!dom.window.document.getElementById('versionButton').textContent.includes('Update available') || !dom.window.document.getElementById('updateDialog').open) throw new Error('Available update did not surface on the version line and modal');
  dom.window.document.getElementById('downloadUpdateButton').click();
  await waitFor(() => qa.updaterSnapshot().downloaded && captured.length === updateDownloadsBefore + 1, 'full packaged HTML update download');
  const downloadedUpdate = await new Promise((resolve, reject) => {
    const reader = new dom.window.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(captured[updateDownloadsBefore]);
  });
  if (downloadedUpdate !== fakePackagedApp) throw new Error('Update flow did not download the full packaged HTML bytes');
  if (downloadNames.at(-1) !== 'Spec_Navigator_v1.1.0.html') throw new Error(`Update download filename was not versioned: ${downloadNames.at(-1)}`);
  dom.window.document.getElementById('updateDialogClose').click();
  fakeHost.failNextOpen = true;
  dom.window.document.getElementById('viewerNextSpec').click();
  await waitFor(() => !dom.window.document.getElementById('specOpenError').hidden, 'spec open error');
  const openErrorText = dom.window.document.getElementById('specOpenError').textContent;
  if (!openErrorText.includes("Couldn't open this spec") || !openErrorText.includes('02_02_02_02 Extra.pdf')) throw new Error(`Spec open error does not name the file: ${openErrorText}`);
  const openErrorPath = dom.window.document.getElementById('specOpenErrorPath').textContent;
  if (!openErrorPath.endsWith('02_02_02_02 Extra.pdf') || !openErrorPath.includes('DIVISION 02')) throw new Error(`Spec open error does not show the full path: ${openErrorPath}`);
  dom.window.document.getElementById('specOpenErrorCopy').click();
  await waitFor(() => clipboardWrites.length === 1, 'copy spec path');
  if (clipboardWrites[0] !== openErrorPath) throw new Error(`Copy path wrote the wrong text: ${clipboardWrites[0]}`);
  dom.window.document.getElementById('viewerPrevSpec').click();
  await waitFor(() => dom.window.document.getElementById('specOpenError').hidden && qa.viewerSnapshot().pages === 12 && qa.viewerSnapshot().selectedIndex === 0, 'recovery after a failed spec open');
  const callTypes = fakeHost.calls.map(call => call.type).filter(type => type !== 'setScale');
  if (callTypes[0] !== 'open' || callTypes.some((type, index) => index > 0 && type === 'open' && callTypes[index - 1] !== 'close')) throw new Error(`Selecting a spec did not close the previous document before opening: ${callTypes.join(',')}`);
  if (activePdfDocuments !== 1) throw new Error(`Switching specs left ${activePdfDocuments} PDF documents open`);

  const filterCount = () => doc.getElementById('filterCount').textContent;
  const visibleSpecRows = () => [...doc.querySelectorAll('#viewerSpecSpacer .viewer-spec-row')];
  if (doc.getElementById('statusCount').textContent !== '5 specs') throw new Error(`Status bar spec count is wrong: ${doc.getElementById('statusCount').textContent}`);
  if (doc.getElementById('statusSync').textContent !== '● Synced' || !doc.getElementById('statusSync').classList.contains('ok')) throw new Error(`Status bar sync state is wrong for a folder project: ${doc.getElementById('statusSync').textContent}`);
  if (doc.getElementById('statusPath').textContent !== 'Demo' || doc.getElementById('statusPath').title !== 'Demo') throw new Error(`Status bar does not show the project source path: ${doc.getElementById('statusPath').textContent}`);
  if (doc.getElementById('statusNotice').textContent !== '') throw new Error('Status bar notice is not empty');
  if (filterCount() !== '5 / 5') throw new Error(`Sidebar filter count is wrong: ${filterCount()}`);
  if (visibleSpecRows().length !== 5 || doc.querySelectorAll('#viewerSpecSpacer .viewer-division-row').length !== 5) throw new Error('Sidebar did not render five spec rows under division headers');
  if (doc.querySelector('#viewerSpecSpacer .viewer-division-row .viewer-division-count')?.textContent !== '1') throw new Error('Division header does not show its spec count');
  const folderOnlyRow = doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]');
  if (!folderOnlyRow.querySelector('.spec-badge')?.textContent.includes('Folder only') || !folderOnlyRow.querySelector('.viewer-spec-meta').textContent.includes('No rev')) throw new Error(`Folder-only row is missing its badge or rev: ${folderOnlyRow.textContent}`);
  if (!doc.querySelector('#viewerSpecSpacer [data-viewer-index="0"] .viewer-spec-meta').textContent.startsWith('Rev A')) throw new Error('Index row does not show its Rev');
  if (!doc.getElementById('projectSwitcher').textContent.includes('Demo')) throw new Error('Project switcher does not name the open project');
  doc.getElementById('projectSwitcher').click();
  const projectMenu = doc.getElementById('projectMenu');
  if (projectMenu.hidden || !projectMenu.textContent.includes('Demo') || !projectMenu.textContent.includes('Open folder') || !projectMenu.textContent.includes('Open ZIP')) throw new Error(`Project switcher menu is incomplete: ${projectMenu.textContent}`);
  if (doc.getElementById('projectSwitcher').getAttribute('aria-expanded') !== 'true') throw new Error('Project switcher did not report its open menu');
  if (!projectMenu.querySelector('[data-project-action="details"]') || projectMenu.querySelector('[data-project-action="details"]').hasAttribute('aria-disabled')) throw new Error('Project details… should be present and enabled');
  if (projectMenu.lastElementChild.dataset.projectAction !== 'close' || projectMenu.lastElementChild.previousElementSibling.getAttribute('role') !== 'separator') throw new Error('Close project is not the last project menu item after a separator');
  if (!projectMenu.contains(doc.activeElement)) throw new Error('Opening the project menu did not move focus into it');
  keydown(doc, { key:'Escape' });
  if (!projectMenu.hidden || doc.body.dataset.view !== 'viewer') throw new Error('Escape did not close only the project menu');
  doc.getElementById('projectSwitcher').click();
  doc.getElementById('viewerViewport').dispatchEvent(new dom.window.Event('pointerdown', { bubbles:true }));
  if (!projectMenu.hidden) throw new Error('Pointerdown outside did not close the project menu');
  const ctrlP = keydown(doc, { key:'p', ctrlKey:true });
  const sidebarSearch = doc.getElementById('viewerSearch');
  if (!ctrlP.defaultPrevented || doc.activeElement !== sidebarSearch) throw new Error('Ctrl+P did not focus the sidebar search');
  if (sidebarSearch.placeholder !== 'Go to spec number or title') throw new Error(`Sidebar search placeholder is wrong: ${sidebarSearch.placeholder}`);
  sidebarSearch.value = '23 11';
  sidebarSearch.dispatchEvent(new dom.window.Event('input', { bubbles:true }));
  if (visibleSpecRows().length !== 1 || visibleSpecRows()[0].querySelector('.viewer-spec-code').textContent !== '23 11 13 00 (54321)') throw new Error(`Typing 23 11 did not leave exactly the spaced 23 11 13 00 row: ${visibleSpecRows().map(row => row.textContent).join(' | ')}`);
  if (filterCount() !== '1 / 5') throw new Error(`Sidebar count did not follow the search: ${filterCount()}`);
  keydown(sidebarSearch, { key:'Enter' });
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 4 && qa.viewerSnapshot().pages === 12, 'Enter opens the first sidebar match');
  if (doc.getElementById('viewerCurrentSpec').textContent !== '23 11 13 00 (54321)') throw new Error(`Current spec does not show the spaced number: ${doc.getElementById('viewerCurrentSpec').textContent}`);
  if (doc.getElementById('viewerCurrentTitle').textContent !== 'Facility fuel piping') throw new Error(`Current spec title is wrong: ${doc.getElementById('viewerCurrentTitle').textContent}`);
  if (doc.getElementById('statusPath').textContent !== 'Demo') throw new Error('Status bar source path changed with the opened spec');
  sidebarSearch.value = '';
  sidebarSearch.dispatchEvent(new dom.window.Event('input', { bubbles:true }));
  if (visibleSpecRows().length !== 5 || filterCount() !== '5 / 5') throw new Error('Clearing the sidebar search did not restore every row');
  const facetPopover = doc.getElementById('facetPopover');
  const openFacet = facet => {
    if (facetPopover.hidden || facetPopover.dataset.facet !== facet) doc.querySelector(`#filterChips [data-facet="${facet}"]`).click();
    if (facetPopover.hidden || facetPopover.dataset.facet !== facet) throw new Error(`The ${facet} chip did not open the facet popover`);
    return facetPopover;
  };
  const facetOfGroup = { divisions:'division', sections:'section', disciplines:'discipline', sources:'source' };
  const scopeInputs = group => [...openFacet(facetOfGroup[group]).querySelectorAll(`[data-viewer-scope-group="${group}"]`)];
  const scopeInput = (group,predicate) => scopeInputs(group).find(input => predicate(input.dataset.viewerScopeKey));
  const scopeKeys = group => scopeInputs(group).map(input => input.dataset.viewerScopeKey);
  const setScope = (input, checked = true) => { input.checked = checked; input.dispatchEvent(new dom.window.Event('change', { bubbles:true })); };
  for (const facet of ['discipline','division','source','section']) if (!doc.querySelector(`#filterChips [data-facet="${facet}"]`)) throw new Error(`Filter chip is missing: ${facet}`);
  openFacet('discipline');
  if (!facetPopover.contains(doc.activeElement) || doc.activeElement.dataset.viewerScopeGroup !== 'disciplines') throw new Error('Opening a facet chip did not move focus to its first option');
  if (!facetPopover.textContent.includes('Match all') || !facetPopover.textContent.includes('Match any') || doc.getElementById('viewerScopeModeAnd').value !== 'and' || doc.getElementById('viewerScopeModeOr').value !== 'or' || !doc.getElementById('viewerScopeModeAnd').closest('#facetPopover')) throw new Error('Facet popover is missing the Match all / Match any switch');
  setScope(scopeInput('disciplines',key => key === 'mechanical'));
  if (filterCount() !== '1 / 5' || visibleSpecRows().length !== 1) throw new Error(`Mechanical discipline did not filter the sidebar to 1 / 5: ${filterCount()}`);
  const disciplineChip = doc.querySelector('#filterChips [data-facet="discipline"]');
  if (!disciplineChip.classList.contains('on') || !disciplineChip.textContent.includes('Mechanical')) throw new Error(`Active discipline chip does not show its value: ${disciplineChip.textContent}`);
  keydown(doc, { key:'Escape' });
  if (!facetPopover.hidden || doc.body.dataset.view !== 'viewer') throw new Error('Escape did not close only the facet popover');
  if (doc.activeElement !== disciplineChip) throw new Error('Closing the facet popover did not return focus to its chip');
  disciplineChip.click();
  if (doc.activeElement?.dataset.viewerScopeKey !== 'mechanical') throw new Error('Reopening a facet did not focus its checked option');
  keydown(doc, { key:'Escape' });
  disciplineChip.querySelector('[data-facet-clear]').click();
  if (filterCount() !== '5 / 5' || disciplineChip.classList.contains('on') || !facetPopover.hidden) throw new Error('The chip × did not clear its facet');
  setScope(scopeInput('divisions',key => key.startsWith('1|')));
  setScope(scopeInput('divisions',key => key.startsWith('23|')));
  if (filterCount() !== '2 / 5') throw new Error(`Two divisions did not filter to 2 / 5: ${filterCount()}`);
  keydown(doc, { key:'Escape' });
  keydown(doc, { key:'[' });
  // §5.8 spec switching: the old pages slide out toward the travel direction while the incoming page slides in.
  if (!doc.getElementById('viewerPages').classList.contains('slide-prev') || !doc.getElementById('viewerLoading').classList.contains('slide-prev')) throw new Error('[ did not slide the old page out and the new one in');
  if (!/translateX\(12px\)/.test(keyframes.get('slide-out-prev')?.at(-1)?.style.getPropertyValue('transform') || '') || !/translateX\(-12px\)/.test(keyframes.get('slide-in-prev')?.[0]?.style.getPropertyValue('transform') || '')) throw new Error('The spec-switch slide is not 12px in the direction of travel');
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && qa.viewerSnapshot().pages === 12, '[ moves to the previous spec in the filtered order');
  if (doc.getElementById('viewerPages').classList.contains('slide-prev') || doc.getElementById('viewerLoading').classList.contains('slide-prev')) throw new Error('The slide classes outlived the spec switch');
  if (!doc.getElementById('viewerPrevSpec').disabled || doc.getElementById('viewerNextSpec').disabled) throw new Error('Spec step buttons do not follow the filtered order');
  keydown(doc, { key:']' });
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 4 && qa.viewerSnapshot().pages === 12, '] skips specs outside the filters');
  keydown(doc, { key:'[' });
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && qa.viewerSnapshot().pages === 12, 'return to the first filtered spec');
  openFacet('division');
  doc.getElementById('facetClear').click();
  if (filterCount() !== '5 / 5' || qa.viewerSnapshot().scopeFilterCount !== 0) throw new Error('Facet popover Clear did not remove every filter');
  keydown(doc, { key:'Escape' });

  doc.getElementById('moreMenuButton').click();
  const moreMenu = doc.getElementById('moreMenu');
  if (moreMenu.hidden) throw new Error('The ⋯ menu did not open');
  if (doc.activeElement?.dataset.themeChoice !== 'dark') throw new Error('Opening the ⋯ menu did not focus the checked theme');
  for (const label of ['Theme','Dark','Light','System','Review reconciliation…','Export audit CSV','Build combined PDF…','Keyboard shortcuts','About & updates']) if (!moreMenu.textContent.includes(label)) throw new Error(`The ⋯ menu is missing ${label}`);
  for (const action of ['build','shortcuts']) if (moreMenu.querySelector(`[data-more-action="${action}"]`)?.hasAttribute('aria-disabled')) throw new Error(`The ⋯ ${action} item is still disabled`);
  moreMenu.querySelector('[data-theme-choice="light"]').click();
  if (doc.documentElement.dataset.theme !== 'light' || !moreMenu.hidden) throw new Error('⋯ → Light did not apply and close');
  if (JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).theme !== 'light') throw new Error('⋯ theme choice was not persisted');
  doc.getElementById('moreMenuButton').click();
  if (moreMenu.querySelector('[data-theme-choice="light"]').getAttribute('aria-checked') !== 'true') throw new Error('⋯ menu does not mark the active theme');
  moreMenu.querySelector('[data-theme-choice="system"]').click();
  if (JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).theme !== 'system' || doc.documentElement.dataset.theme !== 'dark') throw new Error('⋯ → System did not persist and resolve');
  doc.getElementById('moreMenuButton').click();
  moreMenu.querySelector('[data-theme-choice="dark"]').click();
  if (doc.documentElement.dataset.theme !== 'dark') throw new Error('Dark mode did not reactivate');
  doc.getElementById('moreMenuButton').click();
  moreMenu.querySelector('[data-more-action="reconciliation"]').click();
  if (!doc.getElementById('exceptionsDialog').open || !moreMenu.hidden) throw new Error('⋯ → Review reconciliation did not open the audit dialog');
  doc.getElementById('closeDialog').click();
  if (doc.getElementById('exceptionsDialog').open) throw new Error('The audit dialog × did not close it');
  const moreAuditDownloadsBefore = captured.length;
  doc.getElementById('moreMenuButton').click();
  moreMenu.querySelector('[data-more-action="audit"]').click();
  await waitFor(() => captured.length === moreAuditDownloadsBefore + 1, '⋯ audit CSV download');
  if (downloadNames.at(-1) !== 'Spec_Navigator_Full_Audit.csv') throw new Error(`⋯ audit export used the wrong filename: ${downloadNames.at(-1)}`);
  doc.getElementById('moreMenuButton').click();
  moreMenu.querySelector('[data-more-action="build"]').click();
  if (!doc.getElementById('buildPdfDialog').open || !moreMenu.hidden) throw new Error('⋯ → Build combined PDF… did not open the build dialog');
  doc.getElementById('buildPdfClose').click();
  // Shortcut overlay (§5.8): ⋯ → Keyboard shortcuts or ?, closed by Esc; nothing behind it reacts while it is open.
  const shortcutOverlay = doc.getElementById('shortcutOverlay');
  doc.getElementById('moreMenuButton').click();
  moreMenu.querySelector('[data-more-action="shortcuts"]').click();
  if (shortcutOverlay.hidden || !moreMenu.hidden || !shortcutOverlay.contains(doc.activeElement)) throw new Error('⋯ → Keyboard shortcuts did not open the overlay with focus inside it');
  for (const keys of ['Ctrl+O','Ctrl+Shift+O','Ctrl+P','Ctrl+F','Enter / Shift+Enter','[ / ]','H','Ctrl/Cmd + / −','Ctrl/Cmd 0','Esc','?']) if (![...shortcutOverlay.querySelectorAll('kbd')].some(node => node.textContent === keys)) throw new Error(`The shortcut overlay does not list ${keys}`);
  keydown(doc, { key:'Escape' });
  if (!shortcutOverlay.hidden || doc.body.dataset.view !== 'viewer' || doc.activeElement !== doc.getElementById('moreMenuButton')) throw new Error('Esc did not close the shortcut overlay and return focus to ⋯');
  const questionKey = keydown(doc, { key:'?' });
  if (!questionKey.defaultPrevented || shortcutOverlay.hidden) throw new Error('? did not open the shortcut overlay');
  keydown(doc, { key:'h' });
  if (qa.viewerSnapshot().highlightMode) throw new Error('A key pressed over the shortcut overlay reached the viewer');
  keydown(doc, { key:'Escape' });
  if (!shortcutOverlay.hidden || doc.body.dataset.view !== 'viewer') throw new Error('Esc did not close the shortcut overlay opened with ?');
  if (keydown(doc.getElementById('viewerSearch'), { key:'?' }).defaultPrevented || !shortcutOverlay.hidden) throw new Error('Typing ? in a field opened the shortcut overlay');
  // Polish (§5.8) and the deferred review fixes. Rules are read from the CSSOM because jsdom has no
  // layout or animation; real-browser motion and geometry are measured in the task report.
  for (const entry of styleRules) {
    const animation = `${entry.style.getPropertyValue('animation')} ${entry.style.getPropertyValue('animation-fill-mode')}`;
    if (/\b(forwards|both)\b/.test(animation)) throw new Error(`${entry.selectors.join(',')} keeps its last keyframe (fill-mode forwards/both); polish classes must be removed on animationend instead`);
  }
  // Icon buttons: an accessible name and a tooltip; known shortcuts appear in the tooltip as "Action · Key".
  for (const button of doc.querySelectorAll('button')) {
    if (!button.querySelector('svg') || button.textContent.trim()) continue;
    if (!button.getAttribute('aria-label')?.trim() || !button.getAttribute('title')?.trim()) throw new Error(`Icon button ${button.id || button.className} lacks an aria-label or a title tooltip`);
  }
  const iconShortcuts = { viewerHighlightTool:'H', findToggle:'Ctrl+F', viewerPrevSpec:'[', viewerNextSpec:']', viewerZoomIn:'Ctrl/Cmd +', viewerZoomOut:'Ctrl/Cmd −', viewerFindPrev:'Shift+Enter', viewerFindNext:'Enter', findClose:'Esc', projectPanelClose:'Esc', shortcutOverlayClose:'Esc', viewerSearchSummaryClose:'Esc' };
  for (const [id, shortcut] of Object.entries(iconShortcuts)) {
    const button = doc.getElementById(id);
    if (button.dataset.shortcut !== shortcut || !button.title.endsWith(` · ${shortcut}`)) throw new Error(`#${id} tooltip does not name its shortcut ${shortcut}: "${button.title}"`);
  }
  // Tooltips appear after 400 ms, replace the native title while shown, and show the shortcut as a key.
  const tooltip = doc.getElementById('tooltip');
  const findToggleButton = doc.getElementById('findToggle');
  if (!tooltip || tooltip.getAttribute('role') !== 'tooltip' || !tooltip.hidden) throw new Error('The shared #tooltip element is missing or visible at rest');
  const hoverStarted = Date.now();
  findToggleButton.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles:true }));
  if (!tooltip.hidden || findToggleButton.hasAttribute('title')) throw new Error('The tooltip showed at once, or the native title was left to show beside it');
  await waitFor(() => !tooltip.hidden, 'tooltip after hover delay', 2000);
  if (Date.now() - hoverStarted < 380) throw new Error(`The tooltip appeared before 400 ms: ${Date.now() - hoverStarted} ms`);
  if (!tooltip.textContent.startsWith('Find') || tooltip.querySelector('kbd')?.textContent !== 'Ctrl+F') throw new Error(`Tooltip does not read "Find" with a Ctrl+F key: ${tooltip.innerHTML}`);
  findToggleButton.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles:true, relatedTarget:doc.body }));
  if (!tooltip.hidden || findToggleButton.title !== 'Find · Ctrl+F') throw new Error('Leaving the button did not hide the tooltip and restore its title');
  // Reduced motion: the stand-in media query flips on and the kill-switch class follows.
  if (doc.documentElement.classList.contains('reduce-motion')) throw new Error('reduce-motion is set without prefers-reduced-motion');
  for (const selector of ['.reduce-motion *', '.reduce-motion *::before', '.reduce-motion *::after']) {
    if (!/^none/.test(cssValue(selector, 'animation')) || !/^none/.test(cssValue(selector, 'transition'))) throw new Error(`${selector} does not switch off animations and transitions`);
  }
  const setReducedMotion = matches => {
    dom.window.__qaReducedMotion.matches = matches;
    for (const listener of dom.window.__qaReducedMotion.listeners) listener({ matches, media:'(prefers-reduced-motion: reduce)' });
  };
  setReducedMotion(true);
  if (!doc.documentElement.classList.contains('reduce-motion')) throw new Error('prefers-reduced-motion: reduce did not set the reduce-motion class');
  keydown(doc, { key:'f', ctrlKey:true });
  if (doc.getElementById('findBar').hidden || doc.getElementById('findBar').classList.contains('is-entering')) throw new Error('The find bar animated in under reduced motion');
  doc.getElementById('findClose').click();
  setReducedMotion(false);
  if (doc.documentElement.classList.contains('reduce-motion')) throw new Error('Turning reduced motion off did not clear the class');
  // Find bar drops in (translateY −6px plus fade); the class leaves on animationend.
  const findBarElement = doc.getElementById('findBar');
  keydown(doc, { key:'f', ctrlKey:true });
  if (!findBarElement.classList.contains('is-entering') || !/find-bar-in/.test(cssValue('.find-bar.is-entering', 'animation'))) throw new Error('Opening the find bar did not play find-bar-in');
  if (!/translateY\(-6px\)/.test(keyframes.get('find-bar-in')?.[0]?.style.getPropertyValue('transform') || '')) throw new Error('find-bar-in does not start 6px above');
  animationEnd(findBarElement, 'find-bar-in');
  if (findBarElement.classList.contains('is-entering')) throw new Error('The find bar kept is-entering after animationend');
  // Closing the bar cancels a This spec search that has no results yet (token bump), so nothing moves behind it.
  doc.getElementById('viewerDocSearch').value = 'needle';
  keydown(doc.getElementById('viewerDocSearch'), { key:'Enter' });
  const tokenDuringSearch = qa.viewerSnapshot().textSearchToken;
  doc.getElementById('findClose').click();
  if (qa.viewerSnapshot().textSearchToken === tokenDuringSearch || doc.getElementById('viewerFindStatus').textContent === 'Searching…') throw new Error('Closing the find bar did not cancel the running This spec search');
  keydown(doc, { key:'f', ctrlKey:true });
  keydown(doc.getElementById('viewerDocSearch'), { key:'Enter' });
  await waitFor(() => doc.getElementById('viewerFindStatus').textContent === '1 of 3', 'This spec search after a cancelled one');
  // Jumping to a hit pulses it once (scale with an orange glow).
  if (!doc.querySelector('.find-hit.current.pulse')) throw new Error('Jumping to a hit did not pulse it');
  if (!/hit-pulse/.test(cssValue('.find-hit.pulse', 'animation')) || !/scale\(1\.15\)/.test(keyframes.get('hit-pulse')?.find(frame => frame.key === '50%')?.style.getPropertyValue('transform') || '')) throw new Error('The hit pulse is not scale 1 → 1.15 → 1');
  for (const node of doc.querySelectorAll('.find-hit.pulse')) animationEnd(node, 'hit-pulse');
  if (doc.querySelector('.find-hit.pulse')) throw new Error('The hit kept .pulse after animationend');
  doc.getElementById('viewerDocSearch').value = '';
  doc.getElementById('viewerDocSearch').dispatchEvent(new dom.window.Event('search', { bubbles:true }));
  doc.getElementById('findClose').click();
  // Pages: skeleton until drawn, then a 160 ms fade; a re-render of a drawn page does not fade again.
  const fadePage = doc.querySelector('#viewerPages .page[data-page-number="5"]');
  const fadeWrapper = doc.createElement('div');
  fadeWrapper.className = 'canvasWrapper';
  fadePage.prepend(fadeWrapper);
  fakeHost.emit('pagerender', { pageNumber:5 });
  if (!fadePage.classList.contains('is-pending')) throw new Error('A page drawing for the first time is not marked pending (skeleton, canvas hidden)');
  fakeHost.emit('pagerendered', { pageNumber:5, cssTransform:false });
  if (fadePage.classList.contains('is-pending') || !fadePage.classList.contains('is-entering')) throw new Error('A drawn page did not switch from pending to its fade-in');
  animationEnd(fadeWrapper, 'page-fade-in');
  if (fadePage.classList.contains('is-entering')) throw new Error('The page kept is-entering after its fade ended');
  fadeWrapper.appendChild(doc.createElement('canvas'));
  fakeHost.emit('pagerender', { pageNumber:5 });
  fakeHost.emit('pagerendered', { pageNumber:5, cssTransform:false });
  if (fadePage.classList.contains('is-pending') || fadePage.classList.contains('is-entering')) throw new Error('Re-rendering a drawn page faded it again');
  fadeWrapper.remove();
  if (!/page-fade-in/.test(cssValue('#viewerViewport .pdfViewer .page.is-entering .canvasWrapper', 'animation')) || !/^0?\.16s|160ms/.test(cssValue('#viewerViewport .pdfViewer .page.is-entering .canvasWrapper', 'animation').split(' ').find(part => /m?s$/.test(part)) || '')) throw new Error('The page fade-in is not 160 ms');
  if (cssValue('#viewerViewport .pdfViewer .page.is-pending .canvasWrapper', 'opacity') !== '0') throw new Error('A pending page does not hide its partly drawn canvas');
  if (!cssValue('#viewerViewport .pdfViewer .page:is(:not([data-loaded]), .is-pending)::before', 'background-image') || !/page-shimmer/.test(cssValue('#viewerViewport .pdfViewer .page.is-pending.loading::before', 'animation'))) throw new Error('Undrawn pages have no skeleton outline with a shimmer');
  if (cssValue('#viewerViewport .pdfViewer .page', 'box-shadow') !== '0 1px 1px rgba(0,0,0,.35), 0 6px 14px rgba(0,0,0,.35), 0 22px 48px rgba(0,0,0,.35)' || cssValue('#viewerViewport .pdfViewer .page', 'border-radius') !== '2px') throw new Error(`Pages lack the layered §5.8 shadow and 2px radius: ${cssValue('#viewerViewport .pdfViewer .page', 'box-shadow')}`);
  // Deferred 1: 22 px between pages and the same room under the last page (pdf.js's own padding variable).
  if (cssValue('#viewerViewport', '--page-margin') !== '22px auto 0' || cssValue('#viewerViewport', '--pdfViewer-padding-bottom') !== '22px') throw new Error(`Page gaps are not 22px with matching bottom room: ${cssValue('#viewerViewport', '--page-margin')} / ${cssValue('#viewerViewport', '--pdfViewer-padding-bottom')}`);
  // Sidebar slides in and out; the slide classes leave on animationend.
  const sidebarElement = doc.getElementById('viewerSidebar');
  const viewerAppNode = doc.getElementById('viewerApp');
  doc.getElementById('sidebarToggle').click();
  if (!viewerAppNode.classList.contains('sidebar-collapsed') || !viewerAppNode.classList.contains('sidebar-leaving') || !sidebarElement.classList.contains('is-leaving')) throw new Error('Collapsing the sidebar did not slide it out');
  if (cssValue('#viewerApp.sidebar-leaving .viewer-sidebar', 'display') !== 'flex') throw new Error('The leaving sidebar is not kept on screen while it slides out');
  animationEnd(sidebarElement, 'sidebar-out');
  await Promise.resolve();
  if (viewerAppNode.classList.contains('sidebar-leaving') || sidebarElement.classList.contains('is-leaving')) throw new Error('The sidebar kept its leaving classes after animationend');
  doc.getElementById('sidebarToggle').click();
  if (viewerAppNode.classList.contains('sidebar-collapsed') || !sidebarElement.classList.contains('is-entering')) throw new Error('Expanding the sidebar did not slide it in');
  animationEnd(sidebarElement, 'sidebar-in');
  if (sidebarElement.classList.contains('is-entering')) throw new Error('The sidebar kept is-entering after animationend');
  // Zoom readout: a centered translucent pill in monospace.
  if (cssValue('.zoom-hud', 'background-color') !== 'rgba(18,20,24,.78)' && cssValue('.zoom-hud', 'background') !== 'rgba(18,20,24,.78)') throw new Error(`The zoom readout is not the §5.8 pill: ${cssValue('.zoom-hud', 'background')}`);
  if (!/blur/.test(cssValue('.zoom-hud', 'backdrop-filter')) || cssValue('.zoom-hud', 'top') !== '50%' || !/var\(--font-mono\)/.test(cssValue('.zoom-hud', 'font'))) throw new Error('The zoom readout is not centered with backdrop blur in monospace');
  // Controls: pressed states and a 2 px accent focus ring on :focus-visible only.
  for (const selector of ['.bar-icon:active:not(:disabled)', '.find-icon:active:not(:disabled)', '.filter-chip:active', '.btn:active:not(:disabled)', '.bar-menu-item:active']) if (!styleRules.some(entry => entry.selectors.includes(selector))) throw new Error(`No pressed state for ${selector}`);
  if (!/2px solid var\(--accent\)/.test(cssValue(':where(button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])):where(:focus-visible)', 'outline'))) throw new Error('There is no fallback 2px accent focus-visible ring');
  // Deferred 2: one scrollbar — the native vertical bar is hidden (the rail replaces it); horizontal stays for high zoom.
  if (cssValue('.viewer-viewport::-webkit-scrollbar:vertical', 'width') !== '0' && cssValue('.viewer-viewport::-webkit-scrollbar:vertical', 'width') !== '0px') throw new Error('The native vertical scrollbar still shows beside the rail');
  if (!(parseFloat(cssValue('.viewer-viewport::-webkit-scrollbar:horizontal', 'height')) >= 8)) throw new Error('The horizontal scrollbar was hidden too');
  if (cssValue('.viewer-viewport', 'scrollbar-width') || cssValue('.viewer-viewport', 'scrollbar-color')) throw new Error('scrollbar-width/-color on the viewport override the ::-webkit-scrollbar rules in Chromium');
  // M5: Windows High Contrast keeps a page border (pdf.js's own forced-colors border is zeroed by --page-border).
  // pdf.js's scoped forced-colors rule and the app's zero border have equal specificity, so the cascade
  // winner is the last #viewerViewport --page-border rule that applies under forced colors.
  const forcedPageBorder = styleRules.filter(entry => entry.selectors.includes('#viewerViewport') && entry.style.getPropertyValue('--page-border') && (!entry.conditions.length || entry.conditions.some(text => text.includes('forced-colors')))).at(-1);
  if (forcedPageBorder?.style.getPropertyValue('--page-border').trim() !== '1px solid CanvasText') throw new Error(`Forced-colors mode has no page border: ${forcedPageBorder?.style.getPropertyValue('--page-border')}`);
  // V1: the Summary's Export as… button keeps one line beside a two-line subtitle.
  if (cssValue('.search-summary-actions', 'flex-shrink') !== '0' || cssValue('.summary-export > .viewer-tool', 'white-space') !== 'nowrap') throw new Error('The Summary export button can shrink and wrap');
  // V7: the welcome window's left column stops at the mockup width (about 500 px) on wide screens.
  if (!/min\(\s*51\.2%\s*,\s*500px\s*\)/.test(cssValue('#welcomeScreen', 'grid-template-columns'))) throw new Error(`The welcome left column is not capped: ${cssValue('#welcomeScreen', 'grid-template-columns')}`);
  // Deferred 3: chips and the count stay on one row; wrapping is allowed only in a very narrow sidebar.
  if (cssValue('.filter-chips', 'flex-wrap') !== 'nowrap' || cssValue('.filter-chips', 'flex-wrap', '279px') !== 'wrap') throw new Error('Filter chips do not keep one row at the default sidebar width');
  if (cssValue('.filter-chip', 'min-width') !== '0') throw new Error('Filter chips cannot shrink (ellipsis) before wrapping');
  const sectionChip = doc.querySelector('#filterChips [data-facet="section"]');
  if (sectionChip.textContent.trim() !== 'Sect.' || sectionChip.getAttribute('aria-label') !== 'Section' || doc.querySelector('#filterChips [data-facet="discipline"]').getAttribute('aria-label') !== 'Discipline') throw new Error(`The Section chip is not shortened visually with its full accessible name: ${sectionChip.textContent} / ${sectionChip.getAttribute('aria-label')}`);
  // Deferred 5: a narrow document area shrinks the find bar and folds Summary into an icon.
  const summaryButton = doc.getElementById('viewerSearchSummary');
  if (summaryButton.getAttribute('aria-label') !== 'Summary' || !summaryButton.querySelector('svg.find-text-icon') || !summaryButton.querySelector('.find-text-label')) throw new Error('Summary has no icon form with a kept accessible name');
  if (cssValue('.find-text-label', 'position', '600px') !== 'absolute' || cssValue('.find-text-icon', 'display', '600px') !== 'block') throw new Error('Summary does not fold into its icon in a narrow document area');
  if (!(parseFloat(cssValue('.find-field', 'min-width')) <= 80)) throw new Error('The find field cannot shrink enough for a narrow document area');
  // Deferred 6: reduced motion covers the progress line (kill switch above) — its width transition is a transition.
  if (!cssValue('.search-progress', 'transition')) throw new Error('Expected the search progress width transition the kill switch must cover');
  // Deferred 8: the color button is a comfortable target with a visible swatch.
  if (!(parseFloat(dom.window.getComputedStyle(doc.getElementById('highlightColorButton')).width) >= 24) || !(parseFloat(cssValue('#highlightColorButton .hl-swatch', 'width')) >= 10) || !(parseFloat(cssValue('#highlightColorButton .hl-swatch', 'height')) >= 10)) throw new Error('The highlight color button is under 24px or its swatch is not visible');
  // Deferred 9: [hidden] window controls stay hidden; the update error card has a visible red border.
  if (cssValue('.window-controls[hidden]', 'display') !== 'none') throw new Error('.window-controls display:flex overrides [hidden]');
  if (!/var\(--red\)/.test(cssValue('.update-state.error', 'border-color'))) throw new Error('The update error border is not based on --red');
  // Deferred 10: the panel's optional-file checkboxes use the panel's 12.5 px type scale.
  if (dom.window.getComputedStyle(doc.querySelector('#projectPanel .welcome-option')).fontSize !== '12.5px') throw new Error(`Panel optional-file rows are ${dom.window.getComputedStyle(doc.querySelector('#projectPanel .welcome-option')).fontSize}, not 12.5px`);
  // Deferred 7: Tab stays inside the shortcut overlay while it is open.
  doc.getElementById('moreMenuButton').click();
  doc.getElementById('moreMenu').querySelector('[data-more-action="shortcuts"]').click();
  const trapTab = keydown(doc.activeElement, { key:'Tab' });
  const trapShiftTab = keydown(doc.activeElement, { key:'Tab', shiftKey:true });
  if (!trapTab.defaultPrevented || !trapShiftTab.defaultPrevented || !doc.getElementById('shortcutOverlay').contains(doc.activeElement)) throw new Error('Tab left the open shortcut overlay');
  keydown(doc, { key:'Escape' });
  // Highlighter (§5.6) on the General spec (index 0).
  const hlTool = doc.getElementById('viewerHighlightTool');
  const hlColorButton = doc.getElementById('highlightColorButton');
  const hlColorMenu = doc.getElementById('highlightColorMenu');
  const hlPopover = doc.getElementById('highlightPopover');
  const pageSpan = pageNumber => doc.querySelector(`.page[data-page-number="${pageNumber}"] .textLayer span`);
  const pageHighlights = pageNumber => [...doc.querySelectorAll(`.page[data-page-number="${pageNumber}"] .user-hl`)];
  const storedV2 = () => JSON.parse(dom.window.localStorage.getItem('spec-navigator-highlights-v2') || '[]');
  const selectText = (startNode, startOffset, endNode, endOffset) => {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = dom.window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    endNode.parentElement.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles:true, button:0 }));
  };
  if (!hlColorButton.closest('#appBar') || !(hlTool.compareDocumentPosition(hlColorButton) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING) || hlColorButton.getAttribute('aria-controls') !== 'highlightColorMenu') throw new Error('The highlight color button does not sit beside the highlighter');
  if (doc.getElementById('highlightColorSwatch').style.backgroundColor !== 'rgb(255, 228, 92)') throw new Error('The color button does not show the default yellow');
  if (!keydown(doc, { key:'h' }).defaultPrevented || hlTool.getAttribute('aria-pressed') !== 'true' || !doc.getElementById('viewerApp').classList.contains('highlight-mode')) throw new Error('H did not turn the highlighter on');
  keydown(doc, { key:'h' });
  if (hlTool.getAttribute('aria-pressed') !== 'false') throw new Error('H did not turn the highlighter off');
  const typingH = keydown(doc.getElementById('viewerSearch'), { key:'h' });
  if (typingH.defaultPrevented || qa.viewerSnapshot().highlightMode) throw new Error('H while typing toggled the highlighter');
  hlColorButton.click();
  if (hlColorMenu.hidden || hlColorButton.getAttribute('aria-expanded') !== 'true' || hlColorMenu.querySelectorAll('[data-highlight-color]').length !== 4) throw new Error('The color dropdown did not open with four colors');
  if (doc.activeElement?.dataset.highlightColor !== 'yellow' || doc.activeElement.getAttribute('aria-checked') !== 'true') throw new Error('The color dropdown did not focus the current color');
  hlColorMenu.querySelector('[data-highlight-color="green"]').click();
  if (!hlColorMenu.hidden || doc.activeElement !== hlColorButton) throw new Error('Choosing a color did not close the dropdown and return focus');
  if (qa.viewerSnapshot().highlightColor !== 'green' || JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).highlightColor !== 'green') throw new Error('The chosen color was not persisted');
  if (doc.getElementById('highlightColorSwatch').style.backgroundColor !== 'rgb(139, 227, 139)' || hlTool.getAttribute('aria-pressed') !== 'true') throw new Error('Choosing a color did not update the swatch and turn the tool on');
  // "page 1 ordinary text": select "ordinary" (characters 7–15).
  selectText(pageSpan(1).firstChild, 7, pageSpan(1).firstChild, 15);
  await waitFor(() => qa.highlightsForTest().length === 2, 'highlight from a text-layer selection');
  if (!dom.window.getSelection().isCollapsed) throw new Error('The selection was not cleared after highlighting');
  const created = qa.highlightsForTest().at(-1);
  if (created.text !== 'ordinary' || created.textStart !== 7 || created.color !== 'green' || created.pageIndex !== 0 || created.specNumber !== '01_23_45_67' || created.projectId !== firstProjectId || created.fileKey !== generalLegacyKey) throw new Error(`Created highlight is wrong: ${JSON.stringify(created)}`);
  // Same text-content geometry as a find hit for the same characters (no DOM client rects).
  const fakeItem = { str:'page 1 ordinary text', width:420, height:12, transform:[12,0,0,12,72,700] };
  const findRect = dom.window.SpecNav.occurrenceRects([{ item:fakeItem, start:0, end:fakeItem.str.length }], 7, 15, null, null)[0];
  if (created.rects.length !== 1 || ['x','y','width','height'].some(key => !nearly(created.rects[0][key], findRect[key]))) throw new Error(`Highlight rect ${JSON.stringify(created.rects)} differs from the find-hit rect ${JSON.stringify(findRect)}`);
  if (pageHighlights(1).length !== 1 || pageHighlights(1)[0].style.backgroundColor !== 'rgb(139, 227, 139)' || pageHighlights(1)[0].parentElement.nextElementSibling !== doc.querySelector('.page[data-page-number="1"] .textLayer')) throw new Error('The new highlight was not drawn green below page 1\'s text layer');
  if (!storedV2().some(mark => mark.text === 'ordinary' && mark.color === 'green')) throw new Error('The new highlight was not saved to the v2 store');
  // A selection across pages makes one highlight per page: "text" on page 1 and "page" on page 2.
  selectText(pageSpan(1).firstChild, 16, pageSpan(2).firstChild, 4);
  await waitFor(() => qa.highlightsForTest().length === 4, 'one highlight per page for a cross-page selection');
  const crossPage = qa.highlightsForTest().slice(-2).map(mark => `${mark.pageIndex}:${mark.text}`).join(',');
  if (crossPage !== '0:text,1:page') throw new Error(`Cross-page selection made the wrong highlights: ${crossPage}`);
  if (pageHighlights(1).length !== 2 || pageHighlights(2).length !== 1) throw new Error('Cross-page highlights were not drawn on both pages');
  // Tool off: clicking a highlight (hit-tested under the text layer) opens the popover.
  hlTool.click();
  if (hlTool.getAttribute('aria-pressed') !== 'false') throw new Error('The tool button did not turn the highlighter off');
  const stubBox = (node, box) => { node.getBoundingClientRect = () => ({ ...box, right:box.left + box.width, bottom:box.top + box.height, x:box.left, y:box.top }); };
  stubBox(pageHighlights(1)[0], { left:200, top:100, width:80, height:14 });
  stubBox(pageHighlights(1)[1], { left:300, top:100, width:30, height:14 });
  pageSpan(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles:true, cancelable:true, clientX:290, clientY:105 }));
  if (!hlPopover.hidden) throw new Error('A click beside the highlights opened the popover');
  pageSpan(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles:true, cancelable:true, clientX:240, clientY:106 }));
  if (hlPopover.hidden || hlPopover.querySelectorAll('[data-highlight-color]').length !== 4 || !hlPopover.querySelector('#highlightDelete')) throw new Error('Clicking a highlight did not open the four-color popover with Delete');
  if (doc.activeElement?.dataset.highlightColor !== 'green') throw new Error('The highlight popover did not focus the highlight\'s color');
  keydown(doc, { key:'Escape' });
  if (!hlPopover.hidden || doc.body.dataset.view !== 'viewer') throw new Error('Escape did not close only the highlight popover');
  pageSpan(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles:true, cancelable:true, clientX:240, clientY:106 }));
  hlPopover.querySelector('[data-highlight-color="pink"]').click();
  if (!hlPopover.hidden || pageHighlights(1)[0].style.backgroundColor !== 'rgb(255, 155, 200)' || storedV2().find(mark => mark.text === 'ordinary')?.color !== 'pink') throw new Error('Recoloring a highlight did not redraw and save it');
  if (qa.viewerSnapshot().highlightColor !== 'green') throw new Error('Recoloring a highlight changed the tool color');
  stubBox(pageHighlights(1)[0], { left:200, top:100, width:80, height:14 });
  const contextMenu = new dom.window.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:240, clientY:106, button:2 });
  pageSpan(1).dispatchEvent(contextMenu);
  if (hlPopover.hidden || !contextMenu.defaultPrevented) throw new Error('Right-clicking a highlight did not open the popover');
  hlPopover.querySelector('#highlightDelete').click();
  if (!hlPopover.hidden || pageHighlights(1).length !== 1 || qa.highlightsForTest().some(mark => mark.text === 'ordinary') || storedV2().some(mark => mark.text === 'ordinary')) throw new Error('Delete did not remove the highlight everywhere');
  // New revision: a highlight made on another file is re-placed by its text; one whose text is gone is kept as unplaced.
  qa.addHighlightsForTest([
    { id:'rev-moved', projectId:firstProjectId, specNumber:'01_23_45_67', pageIndex:0, text:'Needle is first', color:'blue', rects:[{ x:1, y:1, width:5, height:5 }], createdAt:Date.now(), fileKey:`${generalPdfPath}|1` },
    // "is" occurs twice on page 3 ("Needle is first", "needle is second"); the stored offset picks the second.
    { id:'rev-repeat', projectId:firstProjectId, specNumber:'01_23_45_67', pageIndex:2, text:'is', textStart:28, color:'yellow', rects:[{ x:1, y:1, width:5, height:5 }], createdAt:Date.now(), fileKey:`${generalPdfPath}|1` },
    { id:'rev-gone', projectId:firstProjectId, specNumber:'01_23_45_67', pageIndex:5, text:'Removed clause', color:'pink', rects:[{ x:1, y:1, width:5, height:5 }], createdAt:Date.now(), fileKey:`${generalPdfPath}|1` },
    { id:'other-project', projectId:'another-project', specNumber:'01_23_45_67', pageIndex:0, text:'page', rects:[{ x:1, y:1, width:5, height:5 }], createdAt:Date.now() },
  ]);
  // A scanned spec (no text content) disables the tool with a tooltip.
  fakeScannedText = true;
  doc.getElementById('viewerNextSpec').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && hlTool.getAttribute('aria-disabled') === 'true', 'highlighter disabled on a scanned spec');
  if (hlTool.title !== 'No selectable text in this spec' || doc.querySelectorAll('.user-hl').length !== 0) throw new Error(`Scanned-spec tooltip is wrong: ${hlTool.title}`);
  keydown(doc, { key:'h' });
  if (qa.viewerSnapshot().highlightMode || hlTool.getAttribute('aria-pressed') !== 'false') throw new Error('H turned the highlighter on for a scanned spec');
  fakeScannedText = false;
  doc.getElementById('viewerPrevSpec').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && doc.getElementById('statusNotice').textContent.includes('couldn'), 'revision placement on reopening the General spec');
  if (hlTool.hasAttribute('aria-disabled') || hlTool.title !== 'Highlighter · H') throw new Error('The highlighter stayed disabled on a spec with text');
  const moved = qa.highlightsForTest().find(mark => mark.id === 'rev-moved');
  if (moved.pageIndex !== 2 || moved.textStart !== 0 || moved.fileKey !== generalLegacyKey || moved.unplaced || !nearly(moved.rects[0].x, 72) || !nearly(moved.rects[0].width, 420 * 15 / 78)) throw new Error(`A highlight from another revision was not re-placed by its text: ${JSON.stringify(moved)}`);
  const repeat = qa.highlightsForTest().find(mark => mark.id === 'rev-repeat');
  if (repeat.pageIndex !== 2 || repeat.textStart !== 27 || !nearly(repeat.rects[0].x, 72 + 420 * 27 / 78)) throw new Error(`A repeated phrase was not re-placed at its own occurrence: ${JSON.stringify(repeat)}`);
  const gone = qa.highlightsForTest().find(mark => mark.id === 'rev-gone');
  if (!gone || gone.unplaced !== true || gone.fileKey !== `${generalPdfPath}|1`) throw new Error(`An unplaceable highlight was not kept as unplaced: ${JSON.stringify(gone)}`);
  if (pageHighlights(3).map(node => node.dataset.color).sort().join(',') !== 'blue,yellow,yellow') throw new Error('Page 3 does not show the migrated and the re-placed highlights');
  if (doc.querySelectorAll('.user-hl').length !== 5) throw new Error(`Another project's highlight or the unplaced one was drawn: ${doc.querySelectorAll('.user-hl').length}`);
  const statusNotice = doc.getElementById('statusNotice');
  if (statusNotice.textContent !== "1 highlight couldn't be placed in this revision · Show") throw new Error(`Unplaced notice is wrong: ${statusNotice.textContent}`);
  doc.getElementById('unplacedHighlightsShow').click();
  const unplacedMenu = doc.getElementById('unplacedHighlightsMenu');
  if (unplacedMenu.hidden || !unplacedMenu.textContent.includes('Removed clause') || unplacedMenu.textContent.includes('Needle')) throw new Error(`Show did not list the unplaced highlight: ${unplacedMenu.textContent}`);
  keydown(doc, { key:'Escape' });
  if (!unplacedMenu.hidden) throw new Error('Escape did not close the unplaced list');
  // A full or blocked store must not break highlighting; the status bar says the save failed.
  const realSetItem = dom.window.Storage.prototype.setItem;
  dom.window.Storage.prototype.setItem = function setItem(key, value) {
    if (key === 'spec-navigator-highlights-v2') throw new dom.window.DOMException('Quota exceeded', 'QuotaExceededError');
    return realSetItem.call(this, key, value);
  };
  const bluePage3 = pageHighlights(3).find(node => node.dataset.color === 'blue');
  stubBox(bluePage3, { left:100, top:300, width:60, height:14 });
  pageSpan(3).dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:120, clientY:305, button:2 }));
  hlPopover.querySelector('[data-highlight-color="yellow"]').click();
  dom.window.Storage.prototype.setItem = realSetItem;
  if (!statusNotice.classList.contains('warn') || !statusNotice.textContent.includes('couldn’t be saved') || !pageHighlights(3).every(node => node.dataset.color === 'yellow')) throw new Error(`A failed highlight save was not reported or broke the redraw: ${statusNotice.textContent}`);
  const recolored = pageHighlights(3).find(node => node.dataset.highlightId === 'rev-moved');
  stubBox(recolored, { left:100, top:300, width:60, height:14 });
  pageSpan(3).dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:120, clientY:305, button:2 }));
  hlPopover.querySelector('[data-highlight-color="blue"]').click();
  if (statusNotice.classList.contains('warn') || statusNotice.textContent !== "1 highlight couldn't be placed in this revision · Show" || storedV2().find(mark => mark.id === 'rev-moved')?.color !== 'blue') throw new Error(`The save-failure notice did not clear after a successful save: ${statusNotice.textContent}`);
  const documentSearch = dom.window.document.getElementById('viewerDocSearch');
  const findBar = doc.getElementById('findBar');
  const findStatus = doc.getElementById('viewerFindStatus');
  const findScopeButton = scope => doc.querySelector(`#findScope [data-find-scope="${scope}"]`);
  const searchProgress = doc.getElementById('searchProgress');
  if (!findBar.hidden) throw new Error('The find bar should start hidden behind the find toggle');
  const ctrlF = keydown(doc, { key:'f', ctrlKey:true });
  if (!ctrlF.defaultPrevented || findBar.hidden || doc.activeElement !== documentSearch || doc.getElementById('findToggle').getAttribute('aria-expanded') !== 'true') throw new Error('Ctrl+F did not show #findBar and focus the find field');
  doc.getElementById('findToggle').click();
  if (!findBar.hidden) throw new Error('The find toggle did not hide the find bar');
  doc.getElementById('findToggle').click();
  if (findBar.hidden || doc.activeElement !== documentSearch) throw new Error('The find toggle did not show and focus the find bar');
  if (findScopeButton('spec').getAttribute('aria-checked') !== 'true' || findScopeButton('all').getAttribute('aria-checked') !== 'false' || qa.viewerSnapshot().searchAll) throw new Error('The find scope does not start on This spec');
  documentSearch.value = 'needle';
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => findStatus.textContent === '1 of 3', 'This spec count reads 1 of 3');
  const hitPage = doc.querySelector('#viewerPages .page[data-page-number="3"]');
  await waitFor(() => hitPage.querySelectorAll('.find-hit').length === 2, 'two hits on page 3');
  if (hitPage.querySelectorAll('.find-hit.current').length !== 1 || doc.querySelectorAll('.find-hit.current').length !== 1) throw new Error('Page 3 does not show exactly one current hit');
  const hitLayer = hitPage.querySelector('.find-hit-layer');
  if (hitLayer.parentElement !== hitPage || dom.window.getComputedStyle(hitLayer).pointerEvents !== 'none' || dom.window.getComputedStyle(hitLayer).position !== 'absolute') throw new Error('The hit layer is not a pointer-transparent child of the pdf.js page');
  // I6: after a zoom's drawing delay pdf.js reset() drops children it doesn't know (our layers) but keeps
  // the canvas wrapper and text layer; no scalechanging follows, so the layers come back on pagerender.
  if (!hitPage.querySelector('.user-hl-layer')) throw new Error('Precondition: page 3 should show a highlight next to the find hits');
  const keptCanvasWrapper = doc.createElement('div');
  keptCanvasWrapper.className = 'canvasWrapper';
  keptCanvasWrapper.appendChild(doc.createElement('canvas'));
  hitPage.prepend(keptCanvasWrapper);
  hitPage.querySelector('.user-hl-layer').remove();
  hitPage.querySelector('.find-hit-layer').remove();
  fakeHost.emit('pagerender', { pageNumber:3 });
  const redrawnHighlightLayer = hitPage.querySelector('.user-hl-layer');
  if (!redrawnHighlightLayer || hitPage.querySelectorAll('.find-hit').length !== 2 || hitPage.querySelectorAll('.find-hit.current').length !== 1) throw new Error('Highlights or find hits were not re-attached when pdf.js started re-rendering the page');
  if (redrawnHighlightLayer.nextElementSibling !== hitPage.querySelector('.textLayer')) throw new Error('The re-attached highlight layer is not just below the text layer');
  if (hitPage.classList.contains('is-pending')) throw new Error('A re-render that kept its canvas hid the page');
  keptCanvasWrapper.remove();
  // Fake item: 12 pt text at baseline (72, 700) on a 612 × 792 page. "Needle" starts the item, so its
  // glyph box starts at x = 72 and its top sits one ascent (0.8 em) above the baseline: 792 - 709.6.
  const currentHit = hitPage.querySelector('.find-hit.current');
  const hitPercent = name => parseFloat(currentHit.style[name]);
  if (Math.abs(hitPercent('left') - 72 / 612 * 100) > .01 || Math.abs(hitPercent('top') - (792 - 709.6) / 792 * 100) > .01 || Math.abs(hitPercent('height') - 12 / 792 * 100) > .01) throw new Error(`Hit is not placed over the glyph box: ${currentHit.getAttribute('style')}`);
  const currentHitIndex = () => doc.querySelector('.find-hit.current')?.dataset.searchResultIndex;
  const firstHitIndex = currentHitIndex();
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => findStatus.textContent === '2 of 3' && currentHitIndex() !== firstHitIndex, 'Enter steps to the next hit');
  if (qa.viewerSnapshot().currentPage !== 2) throw new Error('Enter left page 3 before its second hit');
  keydown(documentSearch, { key:'Enter', shiftKey:true });
  await waitFor(() => findStatus.textContent === '1 of 3' && currentHitIndex() === firstHitIndex, 'Shift+Enter steps back');
  keydown(doc, { key:'F3' });
  await waitFor(() => findStatus.textContent === '2 of 3', 'F3 steps forward');
  keydown(doc, { key:'F3', shiftKey:true });
  await waitFor(() => findStatus.textContent === '1 of 3', 'Shift+F3 steps back');
  doc.getElementById('viewerFindPrev').click();
  await waitFor(() => findStatus.textContent === '3 of 3' && qa.viewerSnapshot().currentPage === 7, '↑ wraps to the last hit');
  doc.getElementById('viewerFindNext').click();
  await waitFor(() => findStatus.textContent === '1 of 3' && qa.viewerSnapshot().currentPage === 2, '↓ wraps to the first hit');
  const escapeFind = keydown(doc, { key:'Escape' });
  if (!escapeFind.defaultPrevented || !findBar.hidden || doc.body.dataset.view !== 'viewer' || doc.getElementById('findToggle').getAttribute('aria-expanded') !== 'false') throw new Error('Esc did not hide #findBar');
  const pageHitLayer = () => hitPage.querySelector('.find-hit-layer');
  if (!pageHitLayer() || dom.window.getComputedStyle(pageHitLayer()).display !== 'none') throw new Error('Hits stayed visible after the find bar closed');
  keydown(doc, { key:'f', ctrlKey:true });
  if (findBar.hidden || dom.window.getComputedStyle(pageHitLayer()).display === 'none' || findStatus.textContent !== '1 of 3') throw new Error('Reopening the find bar did not restore the hits');
  doc.getElementById('findOptionsToggle').click();
  const findOptions = doc.getElementById('findOptions');
  if (findOptions.hidden || doc.activeElement !== doc.getElementById('viewerWordModeAnywhere')) throw new Error('The find options popover did not open with focus on the checked word mode');
  keydown(doc, { key:'Escape' });
  if (!findOptions.hidden || findBar.hidden) throw new Error('Esc did not close the find options popover before the find bar');
  documentSearch.value = 'needle; banana';
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => qa.viewerSnapshot().textMatches.length === 5, 'multi-term occurrence search');
  await waitFor(() => dom.window.document.querySelectorAll('.find-hit').length === 5, 'occurrence highlights on every matching page');
  if (dom.window.document.querySelectorAll('.find-hit.current').length !== 1) throw new Error('Search did not show exactly one current hit');
  if (qa.viewerSnapshot().currentPage !== 2) throw new Error(`First search hit did not navigate to page 3: ${qa.viewerSnapshot().currentPage}`);
  const firstActiveResult = currentHitIndex();
  const viewportElement = doc.getElementById('viewerViewport');
  Object.defineProperty(viewportElement, 'scrollHeight', { configurable:true, value:10000 });
  doc.querySelectorAll('#viewerPages .page').forEach((page, index) => { page.getBoundingClientRect = () => ({ top:index * 1000 - viewportElement.scrollTop, left:-viewportElement.scrollLeft, right:612 - viewportElement.scrollLeft, bottom:index * 1000 + 792 - viewportElement.scrollTop, width:612, height:792 }); });
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => currentHitIndex() !== firstActiveResult, 'active highlight occurrence advancement');
  if (qa.viewerSnapshot().currentPage !== 2) throw new Error('Occurrence navigation left a page before cycling through its on-page matches');
  await waitFor(() => doc.querySelectorAll('#viewerScrollRail .rail-tick').length === 2, 'one scroll-rail tick per hit line');
  const currentTick = doc.querySelector('#viewerScrollRail .rail-tick.current');
  if (doc.querySelectorAll('#viewerScrollRail .rail-tick.current').length !== 1 || Math.abs(parseFloat(currentTick.style.top) - (2000 + 792 - 709.6) / 10000 * 100) > .1) throw new Error(`Current rail tick is not at its page offset plus hit y: ${currentTick?.style.top}`);
  delete viewportElement.scrollHeight;
  dom.window.document.getElementById('viewerSearchSummary').click();
  if (dom.window.document.getElementById('viewerSearchSummaryModal').hidden || dom.window.document.querySelectorAll('.search-result-row').length !== 5) throw new Error('Search summary did not list every occurrence');
  // V6: spec numbers in the Summary read with spaces (spec §5.1).
  const summaryHeads = [...doc.querySelectorAll('.search-summary-spec-head')].map(head => head.textContent);
  if (!summaryHeads.some(text => text.startsWith('01 23 45 67')) || summaryHeads.some(text => /\d_\d/.test(text)) || /\d_\d/.test(doc.getElementById('viewerSearchSummarySub').textContent)) throw new Error(`Summary spec numbers are not spaced: ${summaryHeads.join(' | ')} / ${doc.getElementById('viewerSearchSummarySub').textContent}`);
  if (!dom.window.document.getElementById('viewerSearchSummaryBody').textContent.includes('Needle is first and needle is second.')) throw new Error('Search summary did not retain sentence context');
  const repeatedNeedleMark = dom.window.document.querySelectorAll('.search-result-row')[1].querySelector('mark');
  if (!repeatedNeedleMark || !repeatedNeedleMark.previousSibling?.textContent.includes('Needle is first and ')) throw new Error('Search summary did not emphasize the specifically numbered repeated occurrence');
  const summaryExportStart = captured.length;
  dom.window.document.getElementById('viewerSearchSummaryExport').click();
  if (dom.window.document.getElementById('viewerSearchSummaryExportMenu').hidden) throw new Error('Export as menu did not open');
  const docxDocument = qa.viewerSummaryDocxXmlForTest();
  if (!docxDocument.includes('Spec Navigator Search Summary') || !docxDocument.includes('Needle is first')) throw new Error('DOCX summary export is missing expected content');
  await qa.exportSummaryForTest('xlsx');
  await waitFor(() => captured.length === summaryExportStart + 1, 'XLSX summary export');
  const xlsx = XLSX.read(await blobBytes(dom.window,captured[summaryExportStart]),{type:'array'});
  const xlsxRows = XLSX.utils.sheet_to_json(xlsx.Sheets[xlsx.SheetNames[0]]);
  if (xlsxRows.length !== 5 || xlsxRows[0]['Matched Term'].toLowerCase() !== 'needle') throw new Error('XLSX summary export is missing structured occurrence rows');
  await qa.exportSummaryForTest('pdf');
  await waitFor(() => captured.length === summaryExportStart + 2, 'PDF summary export');
  const summaryPdf = await PDFDocument.load(await blobBytes(dom.window,captured[summaryExportStart + 1]));
  if (summaryPdf.getPageCount() < 1) throw new Error('PDF summary export has no pages');
  if (!downloadNames.slice(-2).every((name,index) => name.endsWith(['.xlsx','.pdf'][index]))) throw new Error(`Summary export filenames are incorrect: ${downloadNames.slice(-2).join(',')}`);
  // M2: the Summary is keyboard-modal: viewer shortcuts don't act behind it, Tab stays inside, and Escape
  // closes its export menu, then the Summary itself (before the find bar), returning focus to Summary.
  const summaryModal = doc.getElementById('viewerSearchSummaryModal');
  const summaryExportMenu = doc.getElementById('viewerSearchSummaryExportMenu');
  const modalKeyTarget = () => doc.activeElement || doc.body;
  const beforeModalKeys = qa.viewerSnapshot();
  keydown(modalKeyTarget(), { key:']' });
  keydown(modalKeyTarget(), { key:'h' });
  const modalCtrlP = keydown(modalKeyTarget(), { key:'p', ctrlKey:true });
  keydown(modalKeyTarget(), { key:'f', ctrlKey:true });
  if (qa.viewerSnapshot().selectedIndex !== beforeModalKeys.selectedIndex || qa.viewerSnapshot().highlightMode !== beforeModalKeys.highlightMode || modalCtrlP.defaultPrevented && doc.activeElement === doc.getElementById('viewerSearch') || !summaryModal.contains(doc.activeElement)) throw new Error('A viewer shortcut acted behind the open Summary');
  const summaryFocusable = [...summaryModal.querySelectorAll('button:not(:disabled)')].filter(node => !node.closest('[hidden]'));
  summaryFocusable.at(-1).focus();
  keydown(summaryFocusable.at(-1), { key:'Tab' });
  if (doc.activeElement !== summaryFocusable[0]) throw new Error('Tab left the open Summary');
  if (summaryExportMenu.hidden) doc.getElementById('viewerSearchSummaryExport').click();
  if (summaryExportMenu.hidden) throw new Error('Export as menu did not reopen');
  keydown(modalKeyTarget(), { key:'Escape' });
  if (!summaryExportMenu.hidden || summaryModal.hidden) throw new Error('Escape did not close the Summary export menu first');
  keydown(modalKeyTarget(), { key:'Escape' });
  if (!summaryModal.hidden || findBar.hidden || doc.activeElement !== doc.getElementById('viewerSearchSummary')) throw new Error('Escape did not close only the Summary and return focus to its button');
  // The rail is the persistent vertical scrollbar (the native one is hidden); the viewport still scrolls both ways.
  const railElement = dom.window.document.getElementById('viewerScrollRail');
  if (railElement.hidden || railElement.getAttribute('aria-controls') !== 'viewerViewport' || railElement.tabIndex !== 0 || dom.window.getComputedStyle(railElement).position !== 'absolute') throw new Error('The scroll rail is not the persistent document scrollbar');
  if (!['scroll','auto'].includes(dom.window.getComputedStyle(dom.window.document.getElementById('viewerViewport')).overflowY) || dom.window.getComputedStyle(dom.window.document.getElementById('viewerViewport')).overflowX !== 'auto') throw new Error('The viewer viewport no longer scrolls vertically and horizontally');
  if (dom.window.getComputedStyle(dom.window.document.getElementById('viewerViewport')).position !== 'absolute') throw new Error('The pdf.js container #viewerViewport is not absolutely positioned');
  const sidebarToggle = doc.getElementById('sidebarToggle');
  const viewerAppElement = doc.getElementById('viewerApp');
  if (sidebarToggle.getAttribute('aria-expanded') !== 'true') throw new Error('Sidebar toggle does not report the visible sidebar');
  sidebarToggle.click();
  if (!viewerAppElement.classList.contains('sidebar-collapsed') || sidebarToggle.getAttribute('aria-expanded') !== 'false') throw new Error('Sidebar toggle did not collapse the sidebar');
  if (JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).viewer?.sidebarCollapsed !== true) throw new Error('Collapsed sidebar was not persisted');
  doc.getElementById('viewerCurrentTitle').click();
  if (viewerAppElement.classList.contains('sidebar-collapsed') || sidebarToggle.getAttribute('aria-expanded') !== 'true') throw new Error('Clicking the current title did not reveal its sidebar row');
  const resizer = doc.getElementById('sidebarResizer');
  if (!resizer || resizer.getAttribute('role') !== 'separator') throw new Error('Sidebar resizer is missing');
  keydown(resizer, { key:'ArrowRight' });
  await waitFor(() => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).viewer?.sidebarWidth > 322, 'sidebar width persisted');
  for (let step = 0; step < 20; step++) keydown(resizer, { key:'ArrowRight' });
  await waitFor(() => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).viewer?.sidebarWidth === 420, 'sidebar width clamped to 420');
  if (resizer.getAttribute('aria-valuenow') !== '420' || viewerAppElement.style.getPropertyValue('--sidebar-width') !== '420px') throw new Error('Sidebar resizer did not clamp the width at 420 px');
  for (let step = 0; step < 30; step++) keydown(resizer, { key:'ArrowLeft' });
  await waitFor(() => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).viewer?.sidebarWidth === 240, 'sidebar width clamped to 240');
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key:'+',ctrlKey:true,bubbles:true}));
  if (qa.viewerSnapshot().zoom !== 1.25 || hostCalls('setScale').at(-1).value !== 1.25) throw new Error(`Keyboard zoom did not use a 25% increment: ${qa.viewerSnapshot().zoom}`);
  dom.window.document.getElementById('viewerZoomOut').click();
  if (qa.viewerSnapshot().zoom !== 1) throw new Error(`Zoom button did not use a 25% increment: ${qa.viewerSnapshot().zoom}`);
  const wheelPage = dom.window.document.querySelector('#viewerPages .page[data-page-number="3"]');
  const preWheelScale = fakeHost.scale;
  const preWheelCalls = hostCalls('setScale').length;
  const pageWheel = new dom.window.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true,clientX:300,clientY:200});
  wheelPage.dispatchEvent(pageWheel);
  await waitFor(() => hostCalls('setScale').length > preWheelCalls,'coalesced Ctrl-wheel zoom');
  await new Promise(resolve => setTimeout(resolve,50));
  const wheelCall = hostCalls('setScale').at(-1);
  if (hostCalls('setScale').length !== preWheelCalls + 1) throw new Error('One wheel event did not produce exactly one setScale call');
  if (!pageWheel.defaultPrevented || Math.abs(wheelCall.value / preWheelScale - 1.105) > .01 || JSON.stringify(wheelCall.origin) !== '[300,200]') throw new Error(`Ctrl-wheel did not zoom anchored at the pointer: ${JSON.stringify(wheelCall)}`);
  if (!/%$/.test(dom.window.document.getElementById('zoomHud').textContent) || !dom.window.document.getElementById('zoomHud').classList.contains('visible')) throw new Error('Zoom readout did not appear after wheel zoom');
  const plainWheel = new dom.window.WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true});
  wheelPage.dispatchEvent(plainWheel);
  if (plainWheel.defaultPrevented) throw new Error('A plain wheel event was intercepted by zoom');
  dom.window.document.getElementById('viewerZoomMenu').click();
  const zoomPopover = dom.window.document.getElementById('viewerZoomPopover');
  if (zoomPopover.hidden || zoomPopover.querySelectorAll('[data-zoom-value]').length !== 9) throw new Error('Zoom menu did not list nine presets');
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  if (!zoomPopover.hidden || dom.window.document.body.dataset.view !== 'viewer') throw new Error('Escape did not close only the zoom menu');
  dom.window.document.getElementById('viewerZoomMenu').click();
  zoomPopover.querySelector('[data-zoom-value="page-width"]').click();
  if (hostCalls('setScale').at(-1).value !== 'page-width' || !zoomPopover.hidden) throw new Error('Zoom menu Fit width did not apply and close');
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'0',ctrlKey:true,bubbles:true}));
  if (hostCalls('setScale').at(-1).value !== 'page-width') throw new Error('Ctrl+0 did not request the page-width scale');
  dom.window.document.getElementById('viewerPageInput').value = '6';
  dom.window.document.getElementById('viewerPageInput').dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (qa.viewerSnapshot().hostPage !== 6 || qa.viewerSnapshot().currentPage !== 5) throw new Error(`Page jump did not move the host: ${JSON.stringify(qa.viewerSnapshot())}`);
  await waitFor(() => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).sessions?.[firstProjectId]?.page === 5, 'session restore page saved');
  const savedPreferences = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1'));
  const savedSession = savedPreferences.sessions[firstProjectId];
  if (savedSession.scale !== 'page-width' || savedSession.pdfPath !== generalPdfPath) throw new Error(`Session restore did not save the fit-width scale for the project: ${JSON.stringify(savedSession)}`);
  if (['pdfPath','page','scale','zoom'].some(key => key in savedPreferences.viewer) || 'pendingSession' in savedPreferences) throw new Error(`The single v1 restore slot was not migrated away: ${JSON.stringify(savedPreferences.viewer)}`);
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => qa.viewerSnapshot().currentPage === 7 && qa.viewerSnapshot().hostPage === 8, 'text search page navigation');

  findScopeButton('all').click();
  if (!qa.viewerSnapshot().searchAll || findScopeButton('all').getAttribute('aria-checked') !== 'true' || findScopeButton('spec').getAttribute('aria-checked') !== 'false') throw new Error('All specs did not bind to the search-all state');
  if (JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).viewer?.searchAll !== true) throw new Error('The All specs scope was not persisted');
  documentSearch.value = 'needle';
  keydown(documentSearch, { key:'Enter' });
  if (!qa.viewerSnapshot().searchingAll || searchProgress.hidden) throw new Error('#searchProgress is not visible while an All specs search runs');
  if (!/^\d+ \/ 5$/.test(findStatus.textContent) || !findStatus.classList.contains('busy')) throw new Error(`The find count does not show n / total progress during the search: ${findStatus.textContent}`);
  // A new search while one runs cancels the old one: only the new term's hits remain.
  documentSearch.value = 'banana';
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 10, 'restarted all-spec search');
  if (qa.viewerSnapshot().textMatches.some(match => match.term.toLowerCase() !== 'banana')) throw new Error('A cancelled All specs search leaked results into the new one');
  if (!searchProgress.hidden || findStatus.classList.contains('busy')) throw new Error('#searchProgress stayed visible after the search finished');
  if (maxActivePdfDocuments > 2 || activePdfDocuments !== 1) throw new Error(`A restarted all-spec search did not release its documents: max ${maxActivePdfDocuments}, active ${activePdfDocuments}`);
  documentSearch.value = 'needle';
  keydown(documentSearch, { key:'Enter' });
  keydown(doc, { key:'Escape' });
  if (qa.viewerSnapshot().searchingAll || !searchProgress.hidden || findStatus.textContent !== 'Cancelled' || findBar.hidden) throw new Error('Esc did not cancel the running All specs search first');
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 15, 'all-spec sequential occurrence search');
  if (maxActivePdfDocuments > 2 || activePdfDocuments !== 1) throw new Error(`All-spec search did not keep PDF loading bounded: max ${maxActivePdfDocuments}, active ${activePdfDocuments}`);
  if (!findStatus.textContent.includes('of 15')) throw new Error('All-spec results did not expose cross-document occurrence navigation');
  const division01Scope = scopeInput('divisions',key => key.startsWith('1|'));
  if (!division01Scope) throw new Error('Search scope did not expose Division 01');
  division01Scope.checked = true;
  division01Scope.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (qa.viewerSnapshot().scopeMode !== 'and' || qa.viewerSnapshot().scopedItems !== 1) throw new Error(`AND scope did not select Division 01: ${JSON.stringify(qa.viewerSnapshot())}`);
  if (scopeKeys('disciplines').join(',') !== 'general' || scopeKeys('sections').join(',') !== '01_23' || scopeKeys('sources').join(',') !== 'index') throw new Error(`AND facets did not cascade to compatible choices: ${JSON.stringify({disciplines:scopeKeys('disciplines'),sections:scopeKeys('sections'),sources:scopeKeys('sources')})}`);
  if (!openFacet('section').textContent.includes('01 23')) throw new Error('Section facet does not show the spaced XX XX label');
  doc.getElementById('facetClear').click();
  const division23Scope = scopeInput('divisions',key => key.startsWith('23|'));
  if (!division23Scope) throw new Error('Search scope did not expose Division 23 after clearing the cascade');
  division23Scope.checked = true;
  division23Scope.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  const mechanicalScope = scopeInput('disciplines',key => key === 'mechanical');
  const section2311Scope = scopeInput('sections',key => key === '23_11');
  if (!mechanicalScope || !section2311Scope || scopeKeys('disciplines').length !== 1) throw new Error('Division 23 did not cascade to its compatible discipline and XX_XX section');
  setScope(scopeInput('disciplines',key => key === 'mechanical'));
  if (qa.viewerSnapshot().scopedItems !== 1 || qa.viewerSnapshot().scopeFilterCount !== 2) throw new Error(`Cross-category search scope did not narrow with AND behavior: ${JSON.stringify(qa.viewerSnapshot())}`);
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 3, 'division and discipline scoped search');
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 4 && qa.viewerSnapshot().pages === 12, 'scoped search target document');
  const crossSpecOpen = hostCalls('open').at(-1);
  if (crossSpecOpen.opts.page !== qa.viewerSnapshot().textMatches[qa.viewerSnapshot().textMatchIndex].pageIndex + 1) throw new Error(`Cross-spec hit navigation did not open the hit page: ${JSON.stringify(crossSpecOpen.opts)}`);
  dom.window.document.getElementById('viewerSearchSummary').click();
  const scopedSummary = dom.window.document.getElementById('viewerSearchSummarySub').textContent;
  if (!scopedSummary.includes('DIVISION 23') || !scopedSummary.includes('Mechanical')) throw new Error(`Search summary did not identify its applied scope: ${scopedSummary}`);
  dom.window.document.getElementById('viewerSearchSummaryClose').click();
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => qa.viewerSnapshot().currentPage === 7 && qa.viewerSnapshot().hostPage === 8, 'scoped occurrence navigation');
  openFacet('division');
  doc.getElementById('facetClear').click();
  if (qa.viewerSnapshot().scopedItems !== 5 || qa.viewerSnapshot().scopeFilterCount !== 0) throw new Error('Clear filters did not restore all included specifications');
  const orMode = dom.window.document.getElementById('viewerScopeModeOr');
  orMode.checked = true;
  orMode.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  const orDivision01 = scopeInput('divisions',key => key.startsWith('1|'));
  orDivision01.checked = true;
  orDivision01.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  const orMechanical = scopeInput('disciplines',key => key === 'mechanical');
  if (!orMechanical || scopeKeys('disciplines').length < 3) throw new Error('OR mode incorrectly removed unrelated scope choices');
  orMechanical.checked = true;
  orMechanical.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (qa.viewerSnapshot().scopeMode !== 'or' || qa.viewerSnapshot().scopedItems !== 2 || qa.viewerSnapshot().scopeFilterCount !== 2) throw new Error(`OR scope did not union selected categories: ${JSON.stringify(qa.viewerSnapshot())}`);
  keydown(documentSearch, { key:'Enter' });
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 6, 'OR-union scoped search');
  if (qa.viewerSnapshot().lastSearchSpecCount !== 2 || !qa.viewerSnapshot().lastSearchScopeLabel.startsWith('OR ·')) throw new Error(`OR search did not retain its union scope summary: ${JSON.stringify(qa.viewerSnapshot())}`);
  if (filterCount() !== '2 / 5') throw new Error(`Match any did not union the sidebar list: ${filterCount()}`);
  setScope(doc.getElementById('viewerScopeModeAnd'));
  if (filterCount() !== '0 / 5' || !doc.getElementById('viewerSpecList').textContent.includes('No specs match these filters') || visibleSpecRows().length) throw new Error('Filters that match nothing did not show the empty state');
  keydown(doc, { key:'Escape' });
  doc.getElementById('filterEmptyClear').click();
  if (filterCount() !== '5 / 5' || visibleSpecRows().length !== 5) throw new Error('Empty-state Clear did not restore 5 / 5');
  findScopeButton('spec').click();
  const originalMatchMedia = dom.window.matchMedia;
  dom.window.matchMedia = query => ({ matches:/max-width:\s*899px/.test(query), media:query, addEventListener() {}, removeEventListener() {} });
  sidebarToggle.click();
  if (!viewerAppElement.classList.contains('sidebar-open') || viewerAppElement.classList.contains('sidebar-collapsed') || sidebarToggle.getAttribute('aria-expanded') !== 'true') throw new Error('Narrow-window sidebar toggle did not open the overlay');
  keydown(doc, { key:'Escape' });
  if (viewerAppElement.classList.contains('sidebar-open') || doc.body.dataset.view !== 'viewer') throw new Error('Escape did not close only the sidebar overlay');
  sidebarToggle.click();
  doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]').click();
  if (viewerAppElement.classList.contains('sidebar-open')) throw new Error('Selecting a spec did not close the sidebar overlay');
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12, 'spec opened from the overlay');
  dom.window.matchMedia = originalMatchMedia;
  qa.expandViewerItemsForTest(500);
  const viewerSnapshot = qa.viewerSnapshot();
  if (viewerSnapshot.items !== 500 || viewerSnapshot.navDomRows >= 100 || viewerSnapshot.navDomRows >= viewerSnapshot.navRows) throw new Error(`Viewer table of contents was not virtualized: ${JSON.stringify(viewerSnapshot)}`);
  const closesBeforeReview = hostCalls('close').length;
  keydown(doc, { key:'Escape' });
  if (doc.body.dataset.view !== 'viewer' || hostCalls('close').length !== closesBeforeReview) throw new Error('Escape with no popover open closed the viewer');
  doc.getElementById('projectSwitcher').click();
  projectMenu.querySelector('[data-project-action="close"]').click();
  if (doc.body.dataset.view !== 'welcome') throw new Error('Close project did not return to the welcome view');
  if (doc.title !== 'Spec Navigator' || doc.getElementById('projectSwitcherName').textContent !== '') throw new Error(`Close project did not clear the window title: ${doc.title}`);
  if (dom.window.getComputedStyle(doc.getElementById('viewerApp')).display !== 'none') throw new Error('Closing the viewer did not hide it');
  // M1: Close project unloads the project, so a welcome checkbox change no longer re-reconciles it.
  if (doc.querySelector('#projectCounts [data-count="index"]').textContent !== '0') throw new Error('Close project kept the project loaded');
  const syncRecordsBeforeClosedRule = dom.window.localStorage.getItem('spec-navigator-projects-v2');
  doc.getElementById('toast').textContent = '';
  const closedDat = doc.getElementById('includeRuleDat');
  closedDat.checked = true;
  closedDat.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  closedDat.checked = false;
  closedDat.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (doc.getElementById('toast').textContent.includes('Optional file choices updated') || dom.window.localStorage.getItem('spec-navigator-projects-v2') !== syncRecordsBeforeClosedRule) throw new Error('A welcome checkbox change re-reconciled the closed project');
  if (hostCalls('close').length !== closesBeforeReview + 1) throw new Error('Closing the viewer did not close the viewer host');
  await waitFor(() => activePdfDocuments === 0, 'viewer document released on close');
  doc.querySelector('#recentList [data-project-id]').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles:true }));
  await waitFor(() => doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12, 'viewer reopen from the recent list');
  if (doc.title !== 'Demo \u2014 Spec Navigator') throw new Error(`Reopening the viewer did not restore the window title: ${doc.title}`);
  if (!findBar.hidden) throw new Error('The find bar stayed open across Close project');
  // Rescan now re-reads the open folder in place (no reopen); Change source… picks a new folder under the same identity.
  const statusSync = doc.getElementById('statusSync');
  const projectEntries = () => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).recentProjects || [];
  const syncRecord = () => JSON.parse(dom.window.localStorage.getItem('spec-navigator-projects-v2'))?.[firstProjectId];
  const rescanFromPanel = async label => {
    if (projectPanel.hidden) doc.getElementById('statusPath').click();
    doc.getElementById('rescanNow').click();
    if (statusSync.textContent !== '● Scanning…') throw new Error(`Rescan now did not show the scanning state (${label}): ${statusSync.textContent}`);
    await waitFor(() => statusSync.textContent !== '● Scanning…', `rescan finished (${label})`);
  };
  const opensBeforeRescan = hostCalls('open').length;
  const closesBeforeRescan = hostCalls('close').length;
  await rescanFromPanel('unchanged folder');
  if (statusSync.textContent !== '● Synced' || hostCalls('open').length !== opensBeforeRescan || hostCalls('close').length !== closesBeforeRescan || doc.body.dataset.view !== 'viewer' || qa.viewerSnapshot().pages !== 12) throw new Error('Rescan now did not rescan in place');
  if (projectPanel.hidden || doc.getElementById('projectSyncState').textContent !== 'Synced' || doc.getElementById('projectLastScanned').textContent !== 'Just now') throw new Error('Rescan now closed the panel or did not update its sync rows');
  if (projectEntries().length !== 1 || projectEntries()[0].projectId !== firstProjectId) throw new Error('Rescan now changed the project identity');
  doc.getElementById('projectPanelClose').click();
  const demoPicker = dom.window.showDirectoryPicker;
  let liveFolder = null;
  const changeSourceTo = async rootName => {
    // The same files under another folder name: a moved copy of the project.
    const movedEntries = pkg.entries.map(entry => ({ ...entry, path:entry.path.replace(/^Demo\//, `${rootName}/`) }));
    dom.window.showDirectoryPicker = async () => (liveFolder = makeDirectoryHandle(dom.window, movedEntries, rootName));
    const opensBefore = hostCalls('open').length;
    doc.getElementById('statusPath').click();
    doc.getElementById('changeSource').click();
    await waitFor(() => hostCalls('open').length > opensBefore && doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12 && doc.getElementById('statusPath').textContent === rootName, `Change source… to ${rootName}`);
    dom.window.showDirectoryPicker = demoPicker;
  };
  await changeSourceTo('Moved');
  if (projectEntries().length !== 1 || projectEntries()[0].projectId !== firstProjectId || projectEntries()[0].path !== 'Moved') throw new Error(`Change source… did not keep the project identity: ${JSON.stringify(projectEntries())}`);
  await changeSourceTo('Demo');
  if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || syncRecord().unseen.length) throw new Error(`Change source… to a moved copy flagged specs as updated: ${JSON.stringify(syncRecord().unseen)}`);

  // Synced folder (§5.5): rescans notice new revisions and never pull the open document away.
  const generalRow = () => doc.querySelector('#viewerSpecSpacer [data-viewer-index="0"]');
  const generalFolderPath = 'DIVISION 01 - General Requirements/01_23_45_67 (12345) General.pdf';
  const generalBytes = pkg.entries.find(entry => entry.path === generalPdfPath).bytes;
  const banner = doc.getElementById('specChangedBanner');
  const noticeText = () => doc.getElementById('statusNotice').textContent;
  doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12, 'a spec other than General is open');
  removeFakeFile(liveFolder, generalFolderPath);
  putFakeFile(dom.window, liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r2 General.pdf', generalBytes);
  let opensBeforeSwap = hostCalls('open').length;
  await rescanFromPanel('General r2');
  doc.getElementById('projectPanelClose').click();
  if (!generalRow().querySelector('.spec-updated-dot') || !noticeText().includes('1 updated spec') || noticeText().includes('1 updated specs')) throw new Error(`A new r2 file did not flag General: ${noticeText()}`);
  if (doc.querySelectorAll('#viewerSpecSpacer .spec-updated-dot').length !== 1 || JSON.stringify(syncRecord().unseen) !== '["01_23_45_67"]') throw new Error(`The rescan flagged the wrong specs: ${JSON.stringify(syncRecord().unseen)}`);
  if (hostCalls('open').length !== opensBeforeSwap || qa.viewerSnapshot().selectedIndex !== 1 || !banner.hidden) throw new Error('A rescan that changed another spec disturbed the open document');
  doc.getElementById('reviewUpdates').click();
  if (filterCount() !== '1 / 5' || doc.getElementById('reviewChip').hidden || !doc.getElementById('reviewChip').textContent.includes('Updated · 1')) throw new Error(`Review did not filter the list to the updated spec: ${filterCount()}`);
  generalRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && qa.viewerSnapshot().pages === 12, 'opening the updated General spec');
  if (generalRow().querySelector('.spec-updated-dot') || noticeText().includes('updated') || syncRecord().unseen.length) throw new Error(`Opening General did not clear its dot and the notice: ${noticeText()}`);
  if (filterCount() !== '1 / 5') throw new Error('Opening a reviewed spec dropped it from the Review list');
  doc.getElementById('reviewChip').click();
  if (filterCount() !== '5 / 5' || !doc.getElementById('reviewChip').hidden) throw new Error('The Updated chip did not clear the Review filter');
  // With General open, a newer file shows the banner instead of reloading; Reload keeps the page.
  const pageInput = doc.getElementById('viewerPageInput');
  pageInput.value = '5';
  pageInput.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  await waitFor(() => qa.viewerSnapshot().currentPage === 4, 'General on page 5');
  removeFakeFile(liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r2 General.pdf');
  putFakeFile(dom.window, liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r3 General.pdf', generalBytes);
  opensBeforeSwap = hostCalls('open').length;
  const closesBeforeSwap = hostCalls('close').length;
  await rescanFromPanel('General r3 while open');
  doc.getElementById('projectPanelClose').click();
  if (banner.hidden || banner.textContent !== 'A newer version of this spec is available·Reload' || doc.getElementById('specChangedReload').hidden) throw new Error(`The changed-spec banner did not appear: ${banner.hidden} ${banner.textContent}`);
  if (hostCalls('open').length !== opensBeforeSwap || hostCalls('close').length !== closesBeforeSwap || qa.viewerSnapshot().currentPage !== 4 || qa.viewerSnapshot().selectedIndex !== 0) throw new Error('The open spec was reloaded or moved without Reload');
  if (!generalRow().querySelector('.spec-updated-dot') || !noticeText().includes('1 updated spec')) throw new Error('The open spec’s new file was not flagged');
  doc.getElementById('specChangedReload').click();
  await waitFor(() => hostCalls('open').length === opensBeforeSwap + 1 && qa.viewerSnapshot().pages === 12, 'Reload opens the new file');
  if (hostCalls('open').at(-1).opts.page !== 5 || !banner.hidden || generalRow().querySelector('.spec-updated-dot') || noticeText().includes('updated')) throw new Error(`Reload did not keep the page or clear the banner and flag: ${JSON.stringify(hostCalls('open').at(-1).opts)}`);
  // The open spec leaving the folder keeps it open with a note; it is listed as removed in the panel.
  removeFakeFile(liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r3 General.pdf');
  opensBeforeSwap = hostCalls('open').length;
  await rescanFromPanel('General removed');
  if (banner.hidden || doc.getElementById('specChangedText').textContent !== 'This spec is no longer in the folder' || !doc.getElementById('specChangedReload').hidden || qa.viewerSnapshot().selectedIndex !== -1 || qa.viewerSnapshot().pages !== 12 || hostCalls('open').length !== opensBeforeSwap) throw new Error(`A removed open spec was not kept open with the removed note: ${banner.textContent}`);
  if (doc.getElementById('statusCount').textContent !== '4 specs' || filterCount() !== '4 / 4' || !doc.getElementById('projectRemoved').textContent.includes('01 23 45 67') || doc.getElementById('projectRemoved').hidden) throw new Error(`The removed spec was not dropped from the list and reported: ${doc.getElementById('projectRemoved').textContent}`);
  if (noticeText().includes('updated')) throw new Error('A removed spec was counted as updated');
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes);
  await rescanFromPanel('General restored');
  doc.getElementById('projectPanelClose').click();
  if (banner.hidden || doc.getElementById('specChangedReload').hidden || qa.viewerSnapshot().selectedIndex !== 0 || !doc.getElementById('projectRemoved').hidden) throw new Error('A restored spec did not offer Reload or stayed listed as removed');
  doc.getElementById('specChangedReload').click();
  await waitFor(() => banner.hidden && qa.viewerSnapshot().pages === 12 && !noticeText().includes('updated'), 'Reload of the restored General spec');
  // Optional-file rule changes rescan without flagging anything.
  const tblRule = doc.getElementById('panelRuleTbl');
  for (const checked of [true, false]) {
    tblRule.checked = checked;
    tblRule.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
    if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || noticeText().includes('updated') || syncRecord().unseen.length) throw new Error('Toggling the TBL rule flagged specs as updated');
  }
  if (doc.getElementById('statusCount').textContent !== '5 specs') throw new Error('Toggling the TBL rule did not restore the list');
  // Folder unavailable (OneDrive offline): amber state, last good list and open document kept, retry later.
  const folderValues = liveFolder.values;
  liveFolder.values = async function* values() { throw new dom.window.DOMException('The folder is offline', 'NotFoundError'); };
  opensBeforeSwap = hostCalls('open').length;
  await rescanFromPanel('folder unavailable');
  if (statusSync.textContent !== '● Folder unavailable' || !statusSync.classList.contains('warn') || doc.getElementById('projectSyncState').textContent !== 'Folder unavailable') throw new Error(`An unreadable folder did not show the unavailable state: ${statusSync.textContent}`);
  if (doc.getElementById('statusCount').textContent !== '5 specs' || qa.viewerSnapshot().pages !== 12 || hostCalls('open').length !== opensBeforeSwap || doc.body.dataset.view !== 'viewer') throw new Error('An unavailable folder dropped the list or the open document');
  liveFolder.values = folderValues;
  await rescanFromPanel('folder back');
  doc.getElementById('projectPanelClose').click();
  if (statusSync.textContent !== '● Synced' || statusSync.classList.contains('warn')) throw new Error('The sync state did not recover after the folder came back');
  // The browser rescans on window focus, at most once every 10 s.
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  if (statusSync.textContent !== '● Synced') throw new Error('Window focus rescanned within 10 s of the last scan');
  const realDateNow = dom.window.Date.now;
  dom.window.Date.now = () => realDateNow() + 11000;
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  dom.window.Date.now = realDateNow;
  if (statusSync.textContent !== '● Scanning…') throw new Error('Window focus did not rescan the folder');
  await waitFor(() => statusSync.textContent === '● Synced', 'focus rescan');
  // A slow (online-only) read shows the OneDrive state on the page skeleton.
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes, { delayMs:1500 });
  await rescanFromPanel('slow General');
  doc.getElementById('projectPanelClose').click();
  doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12, 'leave General before the slow read');
  generalRow().click();
  await waitFor(() => doc.getElementById('viewerLoading').textContent.includes('Opening 01 23 45 67'), 'page skeleton while General opens (spaced spec number, V6)');
  if (!doc.querySelector('#viewerLoading .viewer-skeleton-page') || doc.getElementById('viewerLoading').hidden) throw new Error('Opening a spec did not show the page skeleton');
  await waitFor(() => doc.getElementById('viewerLoading').textContent.includes('Downloading from OneDrive'), 'Downloading from OneDrive on a slow read');
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && qa.viewerSnapshot().pages === 12 && doc.getElementById('viewerLoading').hidden, 'slow General finishes opening');
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes);
  await rescanFromPanel('General fast again');
  doc.getElementById('projectPanelClose').click();
  // A scan that comes in during a PDF build waits for it, then runs; the status never sticks on Scanning….
  const extraPath = 'DIVISION 02 - Existing Conditions/02_02_02_02 Extra.pdf';
  const extraRevisionPath = revision => `DIVISION 02 - Existing Conditions/02_02_02_02 r${revision} Extra.pdf`;
  const extraBytes = pkg.entries.find(entry => entry.path === `Demo/${extraPath}`).bytes;
  const extraRow = () => doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]');
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes, { delayMs:600 });
  await rescanFromPanel('slow General for a long build');
  const scannedAtBeforeBuild = syncRecord().lastScannedAt;
  let buildListingDone = false;
  liveFolder.values = async function* values() { await new Promise(resolve => setTimeout(resolve, 100)); yield* folderValues.call(liveFolder); buildListingDone = true; };
  doc.getElementById('rescanNow').click();
  if (statusSync.textContent !== '● Scanning…') throw new Error('The scan before the build did not start');
  doc.getElementById('openBuildPdf').click();
  const downloadsBeforeBuild = captured.length;
  doc.getElementById('buildButton').click();
  removeFakeFile(liveFolder, extraPath);
  putFakeFile(dom.window, liveFolder, extraRevisionPath(2), extraBytes);
  await waitFor(() => buildListingDone, 'the scan listing returns during the build');
  await new Promise(resolve => setTimeout(resolve, 30));
  liveFolder.values = folderValues;
  if (captured.length !== downloadsBeforeBuild) throw new Error('The fake long build finished before the scan listing returned');
  if (statusSync.textContent !== '● Synced' || syncRecord().lastScannedAt !== scannedAtBeforeBuild || extraRow().querySelector('.spec-updated-dot')) throw new Error(`A scan during the build changed state or left the status on ${statusSync.textContent}`);
  await waitFor(() => captured.length === downloadsBeforeBuild + 1, 'the long build finishes', 30000);
  await waitFor(() => syncRecord().lastScannedAt > scannedAtBeforeBuild && statusSync.textContent === '● Synced', 'the deferred scan runs after the build');
  if (!extraRow().querySelector('.spec-updated-dot') || !noticeText().includes('1 updated spec')) throw new Error('The deferred scan did not pick up the change made during the build');
  doc.getElementById('buildPdfClose').click();
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes);
  extraRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12 && !extraRow().querySelector('.spec-updated-dot'), 'opening the updated Extra spec');
  // I4: an optional-file rule change during a PDF build waits for it, then rescans without flagging; a later
  // scan does not flag the newly included file either (rule changes are not content updates, spec §5.5).
  const unseenBeforeRuleBuild = syncRecord().unseen.length;
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes, { delayMs:600 });
  await rescanFromPanel('slow General for a rule change during a build');
  doc.getElementById('openBuildPdf').click();
  const downloadsBeforeRuleBuild = captured.length;
  doc.getElementById('buildButton').click();
  const panelTbl = doc.querySelector('#projectPanel [data-inclusion-rule="tbl"]');
  panelTbl.checked = true;
  panelTbl.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (doc.getElementById('statusCount').textContent !== '5 specs') throw new Error('A rule change re-reconciled while the PDF build held the project');
  await waitFor(() => captured.length === downloadsBeforeRuleBuild + 1, 'the build with a pending rule change finishes', 30000);
  await waitFor(() => doc.getElementById('statusCount').textContent === '6 specs', 'the rule change applies after the build');
  doc.getElementById('buildPdfClose').click();
  if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || syncRecord().unseen.length !== unseenBeforeRuleBuild) throw new Error('The deferred rule change flagged specs as updated');
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes);
  await rescanFromPanel('after the deferred rule change');
  if (doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || syncRecord().unseen.length !== unseenBeforeRuleBuild || !doc.getElementById('projectRemoved').hidden) throw new Error('A scan after a rule change flagged the newly included file');
  panelTbl.checked = false;
  panelTbl.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  await waitFor(() => doc.getElementById('statusCount').textContent === '5 specs', 'TBL rule cleared again');
  doc.getElementById('projectPanelClose').click();

  // Sync state lives in memory for the session: a failing store must not bring dots back or hide updates.
  const realStorageSetItem = dom.window.Storage.prototype.setItem;
  const blockSyncWrites = () => {
    dom.window.Storage.prototype.setItem = function setItem(key, value) {
      if (key === 'spec-navigator-projects-v2') throw new dom.window.DOMException('Quota exceeded', 'QuotaExceededError');
      return realStorageSetItem.call(this, key, value);
    };
  };
  const allowSyncWrites = () => { dom.window.Storage.prototype.setItem = realStorageSetItem; };
  const saveNote = doc.getElementById('projectSyncSaveNote');
  blockSyncWrites();
  doc.querySelector('#viewerSpecSpacer [data-viewer-index="2"]').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 2 && qa.viewerSnapshot().pages === 12, 'a third spec open');
  removeFakeFile(liveFolder, extraRevisionPath(2));
  putFakeFile(dom.window, liveFolder, extraRevisionPath(3), extraBytes);
  await rescanFromPanel('Extra r3 with sync writes failing');
  if (!extraRow().querySelector('.spec-updated-dot') || !noticeText().includes('1 updated spec')) throw new Error('A change was not flagged while sync writes fail');
  if (saveNote.hidden || !saveNote.textContent.includes('isn’t being saved')) throw new Error('The Project panel did not say update tracking is not being saved');
  doc.getElementById('projectPanelClose').click();
  extraRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12 && !extraRow().querySelector('.spec-updated-dot'), 'opening Extra while sync writes fail');
  await rescanFromPanel('rescan after opening Extra, writes failing');
  doc.getElementById('projectPanelClose').click();
  if (extraRow().querySelector('.spec-updated-dot') || noticeText().includes('updated')) throw new Error('A spec opened while sync writes fail got its dot back on the next scan');
  allowSyncWrites();
  await rescanFromPanel('sync writes recover');
  if (!saveNote.hidden || syncRecord().unseen.length) throw new Error('The save note or a stale unseen set survived a successful write');
  doc.getElementById('projectPanelClose').click();
  // No record and the first write fails: the session's own snapshot still flags a later change.
  dom.window.localStorage.removeItem('spec-navigator-projects-v2');
  blockSyncWrites();
  doc.getElementById('projectSwitcher').click();
  projectMenu.querySelector('[data-project-action="close"]').click();
  dom.window.showDirectoryPicker = async () => liveFolder;
  doc.querySelector('#recentList [data-project-id]').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles:true }));
  await waitFor(() => doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12 && statusSync.textContent === '● Synced', 'reopen with sync writes failing');
  dom.window.showDirectoryPicker = demoPicker;
  if (dom.window.localStorage.getItem('spec-navigator-projects-v2') !== null || doc.querySelector('#viewerSpecSpacer .spec-updated-dot')) throw new Error('The first scan with failing writes stored a record or flagged specs');
  extraRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12, 'Extra open before the General change');
  removeFakeFile(liveFolder, generalFolderPath);
  putFakeFile(dom.window, liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r4 General.pdf', generalBytes);
  await rescanFromPanel('General r4 after a failed first write');
  if (!generalRow().querySelector('.spec-updated-dot') || !noticeText().includes('1 updated spec') || saveNote.hidden) throw new Error('A change after a failed first write was not flagged in the session');
  allowSyncWrites();
  // Put the folder back as it was and clear the flags, so the checks below start clean.
  removeFakeFile(liveFolder, 'DIVISION 01 - General Requirements/01_23_45_67 (12345) r4 General.pdf');
  putFakeFile(dom.window, liveFolder, generalFolderPath, generalBytes);
  removeFakeFile(liveFolder, extraRevisionPath(3));
  putFakeFile(dom.window, liveFolder, extraPath, extraBytes);
  await rescanFromPanel('folder restored');
  doc.getElementById('projectPanelClose').click();
  generalRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 0 && qa.viewerSnapshot().pages === 12, 'General reopened after the restore');
  extraRow().click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12 && !doc.querySelector('#viewerSpecSpacer .spec-updated-dot') && syncRecord().unseen.length === 0, 'flags cleared after the restore');
  // A scan still reading when the project closes is discarded.
  const scannedAtBeforeClose = syncRecord().lastScannedAt;
  const opensBeforeClose = hostCalls('open').length;
  let slowListingDone = false;
  liveFolder.values = async function* values() { await new Promise(resolve => setTimeout(resolve, 150)); yield* folderValues.call(liveFolder); slowListingDone = true; };
  doc.getElementById('statusPath').click();
  doc.getElementById('rescanNow').click();
  if (statusSync.textContent !== '● Scanning…') throw new Error('The slow rescan did not start');
  doc.getElementById('projectSwitcher').click();
  projectMenu.querySelector('[data-project-action="close"]').click();
  await waitFor(() => slowListingDone, 'the slow listing finishes after Close project');
  await new Promise(resolve => setTimeout(resolve, 50));
  liveFolder.values = folderValues;
  if (doc.body.dataset.view !== 'welcome' || syncRecord().lastScannedAt !== scannedAtBeforeClose || hostCalls('open').length !== opensBeforeClose || statusSync.textContent === '● Scanning…') throw new Error(`A scan that finished after Close project touched the closed project: ${doc.body.dataset.view} ${statusSync.textContent}`);
  doc.querySelector('#recentList [data-project-id]').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles:true }));
  await waitFor(() => doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12, 'reopen after the synced-folder checks');
  keydown(doc, { key:'f', ctrlKey:true });
  findScopeButton('all').click();
  documentSearch.value = 'needle';
  keydown(documentSearch, { key:'Enter' });
  if (!qa.viewerSnapshot().searchingAll) throw new Error('All specs search did not start before Close project');
  doc.getElementById('projectSwitcher').click();
  projectMenu.querySelector('[data-project-action="close"]').click();
  if (doc.body.dataset.view !== 'welcome') throw new Error('Close project did not close the reopened viewer');
  if (qa.viewerSnapshot().searchingAll || !searchProgress.hidden) throw new Error('Close project did not cancel the running All specs search');
  await waitFor(() => activePdfDocuments === 0, 'viewer document released on Close project');
  await new Promise(resolve => setTimeout(resolve, 100));
  if (activePdfDocuments !== 0 || qa.viewerSnapshot().textMatches.length) throw new Error(`A cancelled search kept running after Close project: ${activePdfDocuments} documents, ${qa.viewerSnapshot().textMatches.length} matches`);

  const noIndexZip = new JSZip();
  noIndexZip.file('Loose/01_23_45_67 General.pdf', await makePdf('Package without an index'));
  const noIndexBytes = await noIndexZip.generateAsync({ type: 'nodebuffer' });
  const dropEvent = new dom.window.Event('drop', { bubbles:true, cancelable:true });
  Object.defineProperty(dropEvent, 'dataTransfer', { value:{ items:[], files:[new dom.window.File([noIndexBytes], 'Loose.zip', { type:'application/zip' })] } });
  doc.getElementById('welcomeScreen').dispatchEvent(dropEvent);
  await waitFor(() => !doc.getElementById('welcomeError').hidden, 'missing-index welcome error');
  if (!doc.getElementById('welcomeError').textContent.includes('Current Project Specifications Index.xlsx') || !doc.getElementById('welcomeError').textContent.includes('Choose another folder')) throw new Error(`Missing-index error is incomplete: ${doc.getElementById('welcomeError').textContent}`);
  if (doc.querySelectorAll('#recentList [data-project-id]').length !== 1) throw new Error('A failed load was added to recent projects');
  const assertNoStaleAnalysis = label => {
    doc.getElementById('toast').textContent = '';
    const datRule = doc.getElementById('includeRuleDat');
    for (const checked of [true, false]) {
      datRule.checked = checked;
      datRule.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
      if (doc.getElementById('panelRuleDat').checked !== checked) throw new Error('The Project panel checkbox did not follow the welcome checkbox');
    }
    if (doc.getElementById('toast').textContent.includes('Optional file choices updated')) throw new Error(`${label} left stale analysis state that re-reconciled on an optional-file change`);
    if (projectCountValues() !== '0,0,0,0,0') throw new Error(`${label} left stale counts in the Project panel: ${projectCountValues()}`);
  };
  assertNoStaleAnalysis('Missing-index failure');

  const folderPicker = dom.window.showDirectoryPicker;
  dom.window.showDirectoryPicker = async () => makeDirectoryHandle(dom.window, [{ path:'Empty/Current Project Specifications Index.xlsx', bytes:pkg.workbook }], 'Empty');
  doc.getElementById('openFolderAction').click();
  await waitFor(() => doc.getElementById('welcomeError').textContent.includes('No specification PDFs'), 'zero-PDF welcome error');
  dom.window.showDirectoryPicker = folderPicker;
  if (!doc.getElementById('welcomeError').textContent.includes('then open the project again')) throw new Error(`Zero-PDF error does not explain the remedy: ${doc.getElementById('welcomeError').textContent}`);
  if (doc.querySelectorAll('#recentList [data-project-id]').length !== 1) throw new Error('A zero-PDF load was added to recent projects');
  assertNoStaleAnalysis('Zero-PDF failure');

  // I4: a rule ticked on the welcome window before opening is not a content update when the project opens.
  const unseenBeforeWelcomeRule = JSON.parse(dom.window.localStorage.getItem('spec-navigator-projects-v2'))[firstProjectId].unseen.length;
  const welcomeTbl = doc.getElementById('includeRuleTbl');
  welcomeTbl.checked = true;
  welcomeTbl.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  doc.querySelector('#recentList [data-project-id]').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles:true }));
  await waitFor(() => doc.getElementById('welcomeError').hidden && doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12, 'recent project reopen');
  const welcomeRuleRecord = JSON.parse(dom.window.localStorage.getItem('spec-navigator-projects-v2'))[firstProjectId];
  if (doc.getElementById('statusCount').textContent !== '6 specs' || doc.querySelector('#viewerSpecSpacer .spec-updated-dot') || welcomeRuleRecord.unseen.length !== unseenBeforeWelcomeRule || welcomeRuleRecord.inclusionRules?.tbl !== true) throw new Error(`Ticking TBL before opening flagged the newly included file: ${JSON.stringify(welcomeRuleRecord.unseen)}`);
  welcomeTbl.checked = false;
  welcomeTbl.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  await waitFor(() => doc.getElementById('statusCount').textContent === '5 specs', 'TBL cleared after the welcome rule check');
  await waitFor(() => !doc.getElementById('welcomeStatus').textContent.includes('again'), 'reopen hint cleared');
  const reopenedRows = doc.querySelectorAll('#recentList [data-project-id]');
  if (reopenedRows.length !== 1 || reopenedRows[0].dataset.projectId !== firstProjectId) throw new Error('Reopening the same folder did not reuse its project identity');

  reopenedRows[0].dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:40, clientY:40 }));
  if (doc.getElementById('recentMenu').hidden) throw new Error('Right-click did not open the recent project menu');
  doc.querySelector('#recentMenu [data-recent-action="remove"]').click();
  if (doc.querySelectorAll('#recentList [data-project-id]').length !== 0 || !doc.getElementById('recentList').textContent.includes('No recent projects')) throw new Error('Remove from list did not remove the recent project');
  // I3: Remove takes only the recents row; the identity registry still knows the folder, so reopening it
  // gets the same projectId and its highlights stay reachable.
  doc.getElementById('openFolderAction').click();
  await waitFor(() => doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12, 'removed project reopened');
  await waitFor(() => doc.querySelectorAll('#recentList [data-project-id]').length === 1, 'reopened project listed again');
  if (doc.querySelector('#recentList [data-project-id]').dataset.projectId !== firstProjectId) throw new Error('A project removed from recents got a new identity when reopened');
  const knownAfterRemove = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).knownProjects || [];
  if (knownAfterRemove[0]?.projectId !== firstProjectId || knownAfterRemove[0]?.path !== 'Demo') throw new Error(`The identity registry was not persisted: ${JSON.stringify(knownAfterRemove)}`);
  // I1: session restore is per project. Demo at spec 2 page 5, then Other, then Demo again.
  const sessionsNow = () => JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).sessions || {};
  doc.querySelector('#viewerSpecSpacer [data-viewer-index="1"]').click();
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 1 && qa.viewerSnapshot().pages === 12, 'Demo second spec open');
  doc.getElementById('viewerPageInput').value = '5';
  doc.getElementById('viewerPageInput').dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  await waitFor(() => sessionsNow()[firstProjectId]?.page === 4, 'Demo session saved at page 5');
  const demoSessionPath = sessionsNow()[firstProjectId].pdfPath;
  const sessionPicker = dom.window.showDirectoryPicker;
  dom.window.showDirectoryPicker = async () => makeDirectoryHandle(dom.window, pkg.entries.map(entry => ({ ...entry, path:entry.path.replace(/^Demo\//, 'Other/') })), 'Other');
  const opensBeforeOther = hostCalls('open').length;
  doc.getElementById('projectSwitcher').click();
  doc.querySelector('#projectMenu [data-project-action="folder"]').click();
  await waitFor(() => doc.title === 'Other \u2014 Spec Navigator' && hostCalls('open').length > opensBeforeOther && qa.viewerSnapshot().pages === 12, 'second project opened');
  const otherId = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).recentProjects[0].projectId;
  if (otherId === firstProjectId || qa.viewerSnapshot().selectedIndex !== 0 || hostCalls('open').at(-1).opts.page !== 1) throw new Error(`A new project did not start at its first spec and page: ${JSON.stringify(hostCalls('open').at(-1).opts)}`);
  if (sessionsNow()[firstProjectId]?.pdfPath !== demoSessionPath || sessionsNow()[firstProjectId]?.page !== 4) throw new Error(`Opening another project overwrote Demo's session: ${JSON.stringify(sessionsNow())}`);
  dom.window.showDirectoryPicker = sessionPicker;
  const opensBeforeDemo = hostCalls('open').length;
  doc.getElementById('projectSwitcher').click();
  doc.querySelector(`#projectMenu [data-project-id="${firstProjectId}"]`).click();
  await waitFor(() => doc.title === 'Demo \u2014 Spec Navigator' && hostCalls('open').length > opensBeforeDemo && qa.viewerSnapshot().pages === 12, 'Demo reopened from the switcher');
  if (qa.viewerSnapshot().selectedIndex !== 1 || hostCalls('open').at(-1).opts.page !== 5) throw new Error(`Switching back did not restore Demo's spec and page: index ${qa.viewerSnapshot().selectedIndex}, ${JSON.stringify(hostCalls('open').at(-1).opts)}`);
  if (!sessionsNow()[otherId] || !sessionsNow()[firstProjectId]) throw new Error(`Both projects should keep a session: ${JSON.stringify(sessionsNow())}`);

  // Desktop edition through a fake bridge: the native window title follows the project (I2).
  const nativeTitles = [];
  const missingDesktopPaths = new Set();
  let desktopPickerPath = '/Projects/Gone';
  const desktopName = path => String(path).split('/').pop();
  const desktopFiles = path => pkg.entries.map(entry => ({ name:entry.path.split('/').pop(), size:entry.bytes.length, lastModified:1754000000000, type:'', __relativePath:entry.path.replace(/^Demo\//, `${desktopName(path)}/`), arrayBuffer:async () => new dom.window.Uint8Array(entry.bytes).buffer }));
  let desktopWatchers = 0;
  dom.window.__SPEC_NAVIGATOR_DESKTOP__ = {
    window:{ setTitle:async title => { nativeTitles.push(title); } },
    basename:desktopName,
    chooseFolder:async () => ({ __desktopDirectory:true, path:desktopPickerPath, name:desktopName(desktopPickerPath) }),
    readDirectory:async path => { if (missingDesktopPaths.has(path)) throw new Error('No such file or directory (os error 2)'); return desktopFiles(path); },
    statPath:async path => ({ exists:!missingDesktopPaths.has(path), mtime:0, size:0 }),
    watchDirectory:async () => { desktopWatchers++; return () => {}; },
  };
  const openDesktopFolder = async path => {
    desktopPickerPath = path;
    doc.getElementById('projectSwitcher').click();
    doc.querySelector('#projectMenu [data-project-action="folder"]').click();
    await waitFor(() => doc.body.dataset.view === 'viewer' && qa.viewerSnapshot().pages === 12 && doc.getElementById('statusSync').textContent === '● Synced' && JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).recentProjects[0].path === path, `desktop project ${path} opened`);
  };
  await openDesktopFolder('/Projects/Gone');
  await openDesktopFolder('/Projects/Demo');
  if (nativeTitles.at(-1) !== 'Demo \u2014 Spec Navigator') throw new Error(`The native window title did not show the project: ${JSON.stringify(nativeTitles)}`);
  // M3: a recent project that has gone missing, picked from the switcher, reports it and keeps Demo open.
  missingDesktopPaths.add('/Projects/Gone');
  const goneId = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1')).recentProjects.find(entry => entry.path === '/Projects/Gone').projectId;
  doc.getElementById('projectSwitcher').click();
  doc.querySelector(`#projectMenu [data-project-id="${goneId}"]`).click();
  await waitFor(() => doc.getElementById('toast').textContent.includes('Gone was not found'), 'missing project notice in the viewer');
  if (doc.body.dataset.view !== 'viewer' || doc.title !== 'Demo \u2014 Spec Navigator' || qa.viewerSnapshot().pages !== 12 || !doc.getElementById('welcomeError').hidden) throw new Error('Opening a missing recent project from the switcher closed the open project');
  doc.getElementById('projectSwitcher').click();
  if (!doc.querySelector(`#projectMenu [data-project-id="${goneId}"] .project-menu-mark.missing`)) throw new Error('The missing project was not marked Not found in the switcher');
  doc.getElementById('projectSwitcher').click();
  // M4: with the watcher running, a focus checks the root still exists; a moved folder reads unavailable.
  await waitFor(() => desktopWatchers > 0, 'desktop watcher started');
  await new Promise(resolve => setTimeout(resolve, 0));
  missingDesktopPaths.add('/Projects/Demo');
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  await waitFor(() => doc.getElementById('statusSync').textContent === '● Folder unavailable', 'a moved root reads Folder unavailable on focus');
  missingDesktopPaths.delete('/Projects/Demo');
  doc.getElementById('projectSwitcher').click();
  doc.querySelector('#projectMenu [data-project-action="close"]').click();
  if (nativeTitles.at(-1) !== 'Spec Navigator') throw new Error(`Close project did not reset the native window title: ${JSON.stringify(nativeTitles)}`);
  delete dom.window.__SPEC_NAVIGATOR_DESKTOP__;

  if (errors.length) throw errors[0];
  console.log('Dedicated folder selection: PASS');
  const migrationDom = new JSDOM(fs.readFileSync('Spec_Navigator.html', 'utf8'), {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://local.spec-navigator.test/#qa-theme',
    virtualConsole: vc,
    beforeParse(window) {
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.crypto = webcrypto;
      window.localStorage.setItem('spec-navigator-preferences-v1', JSON.stringify({ theme: 'light' }));
    },
  });
  if (migrationDom.window.document.documentElement.dataset.theme !== 'dark') throw new Error('Theme migration did not reset a saved light theme to dark');
  migrationDom.window.close();
  console.log('Theme migration: PASS (saved light theme resets to dark once)');
  console.log('Welcome window: PASS (Ctrl+O, opening goes straight to the viewer, recent project row with spec count, view switching, inline missing-index and zero-PDF errors with no stale analysis, identity reuse on reopen, remove from list)');
  console.log('Optional PDF rules: PASS (DAT, APP, hyphen, and TBL default exclusions; opt-in duplicates preserved)');
  console.log('Highest r# selection: PASS (standard r3 selected over r1 without suppressing selected optional duplicates)');
  console.log('Synthetic package reconciliation: PASS (4 index rows, 2 matches, 2 index exceptions, 3 folder-only PDFs)');
  console.log('Full audit CSV: PASS (matched, folder-only, missing, and all exclusion reasons)');
  console.log('Merged searchable PDF: PASS (1 TOC + all 6 eligible source pages)');
  console.log('Forward and exact-row return links: PASS (5 specs, 6 source pages)');
  console.log('Lossless stream deduplication: PASS');
  console.log('In-app Spec Viewer: PASS (pdf.js viewer host, close-before-open spec switching, virtualized 500-spec contents, opt-in all-spec sequential search, bounded PDF loading)');
  console.log('Merged viewer bar: PASS (mockup item order, project switcher menu with Project details… and Close project, focus moves into popovers, ⋯ menu theme/reconciliation/audit/build/shortcuts, Ctrl+F find toggle, uniform 30px icons, no drag region in the browser)');
  console.log('Project panel: PASS (no dashboard, opens from Project details… and the status bar path, counts 4/2/3/2/6, source/sync/last scanned, synced optional-file checkboxes rescan in place, audit dialog tabs and CSV, build dialog, Rescan now rescans in place and Change source… keeps the project identity, Esc/outside/× close with focus return)');
  console.log('Shortcut overlay: PASS (⋯ → Keyboard shortcuts and ?, lists every §5.8 shortcut, Esc closes, blocks keys behind it, ? while typing is ignored)');
  console.log('Sidebar: PASS (Ctrl+P search by spaced number, Enter opens, filter chips with Match all/any, shown/total count, empty state with Clear, [ ] in filtered order, resizable 240–420 px, narrow overlay)');
  console.log('Status bar: PASS (● Synced / Scanning… / amber Folder unavailable, project source path, spec count)');
  console.log('Synced folder: PASS (first scan flags nothing, r2 swap flags one spec with a dot and "1 updated spec · Review", Review filter, opening clears, open-spec change shows the Reload banner without reopening and Reload keeps the page, removed open spec stays with a note and is listed as removed, rule changes rescan in place without flagging, unavailable folder keeps the list, focus rescan throttled to 10 s, slow read shows Downloading from OneDrive, a scan during a PDF build runs after it and ends Synced, failing sync writes keep flags in memory with a panel note, a scan after Close project is discarded)');
  console.log('pdf.js rendering: PASS (33.5 MP canvas cap, no custom output scale, no translateX(-50%) pages, inline open error with Copy path)');
  console.log('Highlighter: PASS (v1.0.4 migration to project + spec number in yellow, H and color dropdown, selection to text-content rects equal to find-hit rects, one highlight per page, layer below the text layer with multiply, click and right-click popover recolor/delete, scanned spec disabled, revision re-anchoring with unplaced notice)');
  console.log('Polish: PASS (icon tooltips after 400 ms with shortcuts, reduced-motion kill switch, find bar drop-in, sidebar slide, spec-switch slide, hit pulse, page skeleton and fade-in, layered page shadows with 22 px gaps, centered zoom pill, pressed and focus-visible states, no fill-mode forwards)');
  console.log('Deferred polish fixes: PASS (bottom page room, rail as the only vertical scrollbar, one-row chips, narrow find bar, find close cancels This spec search, overlay focus trap, 24 px color button, [hidden] window controls, red update error border, 12.5 px panel checkboxes)');
  console.log('Viewer QoL: PASS (visible scroll rail, sidebar toggle, Escape keeps the viewer open, Close project returns to welcome)');
  console.log('Find bar: PASS (Ctrl+F floating bar, 1 of 3 count, Enter/Shift+Enter, F3/Shift+F3, ↑ ↓ wrap, hits over glyph boxes on the pdf.js page, rail ticks at page offset plus hit y, options popover, Esc closes popover then bar)');
  console.log('Search progress: PASS (All specs n / total count and progress line while busy, new search and Close project cancel cleanly, Esc cancels first)');
  console.log('Occurrence search UX: PASS (live counts, within/standalone word modes, grouped context, DOCX model plus XLSX/PDF exports)');
  console.log('Viewer zoom controls: PASS (25% commands, pointer-anchored wheel zoom, fit width, page and zoom session restore)');
  console.log('Filter facets: PASS (cascading Match all, Match any unions, division, XX XX section, discipline, source)');
  console.log('Standalone updater: PASS (semver, trusted manifest, version badge, update prompt, changelog, full HTML download)');
  dom.window.close();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
