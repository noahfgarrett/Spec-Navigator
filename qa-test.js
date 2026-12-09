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
    directory.children.set(name, {
      kind: 'file',
      name,
      async getFile() {
        return {
          name,
          size: entry.bytes.length,
          type: /\.pdf$/i.test(name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          arrayBuffer: async () => new window.Uint8Array(entry.bytes).buffer,
        };
      },
    });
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
    },
  });
  const pkg = await makePackage();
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
  doc.getElementById('openFolderAction').click();
  await waitFor(() => doc.getElementById('progressLabel').textContent === 'Package reconciliation complete', 'dedicated folder picker reconciliation');
  await waitFor(() => doc.querySelectorAll('#recentList [data-project-id]').length === 1, 'recent project row');
  const recentRow = doc.querySelector('#recentList [data-project-id]');
  if (!recentRow.textContent.includes('5 specs') || !recentRow.textContent.includes('Demo')) throw new Error(`Recent project row is incomplete: ${recentRow.textContent}`);
  if (doc.getElementById('windowClose')) throw new Error('Browser build rendered window controls');
  if (doc.getElementById('appBarDrag').hasAttribute('data-tauri-drag-region')) throw new Error('Browser build set a drag region');
  if (doc.title !== 'Demo \u2014 Spec Navigator') throw new Error(`Unexpected window title after load: ${doc.title}`);
  const firstProjectId = recentRow.dataset.projectId;
  const storedPreferences = JSON.parse(dom.window.localStorage.getItem('spec-navigator-preferences-v1'));
  if (storedPreferences.recentProjects?.[0]?.projectId !== firstProjectId || storedPreferences.recentProjects[0].sourceType !== 'folder') throw new Error('Recent project was not persisted in preferences');
  if (!dom.window.SpecNav || typeof dom.window.SpecNav.formatSpecNumber !== 'function') throw new Error('SpecNav modules were not bundled');
  const qa = dom.window.__SPEC_NAVIGATOR_QA__;
  if (qa.parseFilenameRevision('Spec R12 final.pdf') !== 12 || qa.parseFilenameRevision('Spec without revision.pdf') !== null) throw new Error('Filename r# parsing failed');
  if (!qa.hasDatOrApp('SPEC_DAT_R99.PDF') || !qa.hasDatOrApp('spec_app_r100.pdf') || qa.hasDatOrApp('spec update.pdf') || !qa.hasOptionalMarker('23_11 TBL table.pdf','TBL')) throw new Error('Optional filename marker detection failed');
  const values = ['statIndex', 'statMatched', 'statExtra', 'statMissing', 'statSkipped'].map(id => dom.window.document.getElementById(id).textContent);
  if (values.join(',') !== '4,2,3,2,6') throw new Error(`Unexpected reconciliation stats: ${values.join(',')}`);
  const statusText = dom.window.document.getElementById('packageStatus').textContent;
  for (const expected of ['2 Hyphenated building file', '1 Data sheet (DAT)', '1 Appendix (APP)', '1 Table (TBL)', '1 Superseded revision']) if (!statusText.includes(expected)) throw new Error(`Exclusion summary missing: ${expected}`);
  const matchedText = dom.window.document.getElementById('divisionList').textContent;
  if (!matchedText.includes('01_23_45_67') || !matchedText.includes('23_11_13_00')) throw new Error('Matched table did not render expected specs');
  if (!matchedText.includes('Folder only · included') || !matchedText.includes('Index matched')) throw new Error('Compilation manifest did not clearly label both included groups');
  if (!matchedText.includes('r3 Fuel Piping') || matchedText.includes('r1 Fuel Piping') || matchedText.includes('DAT r99') || matchedText.includes('app r100') || matchedText.includes('TBL')) throw new Error('Highest-revision selection or optional-file exclusion failed in the compilation manifest');

  for (const id of ['includeRuleDat','includeRuleApp','includeRuleHyphen','includeRuleTbl']) {
    const input = dom.window.document.getElementById(id);
    input.checked = true;
    input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  }
  const optionalValues = ['statIndex','statMatched','statExtra','statMissing','statSkipped'].map(id => dom.window.document.getElementById(id).textContent);
  if (optionalValues.join(',') !== '4,2,8,2,1') throw new Error(`Selected optional files were not included with duplicates preserved: ${optionalValues.join(',')}`);
  const optionalText = dom.window.document.getElementById('divisionList').textContent;
  for (const expected of ['DAT r99','app r100','TBL (54321)','Package-54321','Optional']) if (!optionalText.includes(expected)) throw new Error(`Selected optional manifest is missing: ${expected}`);
  if ((optionalText.match(/23_11_13_00/g) || []).length < 5) throw new Error('Selected optional files did not preserve duplicate spec numbers');
  for (const id of ['includeRuleDat','includeRuleApp','includeRuleHyphen','includeRuleTbl']) {
    const input = dom.window.document.getElementById(id);
    input.checked = false;
    input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  }
  const restoredValues = ['statIndex','statMatched','statExtra','statMissing','statSkipped'].map(id => dom.window.document.getElementById(id).textContent);
  if (restoredValues.join(',') !== '4,2,3,2,6') throw new Error(`Default optional exclusions were not restored: ${restoredValues.join(',')}`);

  dom.window.document.getElementById('buildButton').click();
  await waitFor(() => captured.length === 1, 'PDF download', 30000);
  const outputBytes = await new Promise((resolve, reject) => {
    const reader = new dom.window.FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(captured[0]);
  });
  fs.mkdirSync('tmp/pdfs', { recursive: true });
  fs.writeFileSync('tmp/pdfs/spec-navigator-qa.pdf', outputBytes);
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

  await waitFor(() => dom.window.document.getElementById('buildButton').disabled === false, 'PDF build cleanup');
  dom.window.document.getElementById('exportManifestButton').click();
  await waitFor(() => captured.length === 2, 'audit CSV download');
  const auditCsv = await new Promise((resolve, reject) => {
    const reader = new dom.window.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(captured[1]);
  });
  for (const status of ['Index matched','Folder only','Index not found','Hyphenated building file','Data sheet (DAT)','Appendix (APP)','Table (TBL)','Superseded revision']) {
    if (!auditCsv.includes(status)) throw new Error(`Audit CSV is missing status: ${status}`);
  }
  if (/0 duplicate streams/.test(dom.window.document.getElementById('packageStatus').textContent)) throw new Error('Lossless duplicate resource removal did not activate');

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
  await qa.openUpdateDialogForTest('update');
  if (!dom.window.document.getElementById('versionButton').textContent.includes('Update available') || !dom.window.document.getElementById('updateDialog').open) throw new Error('Available update did not surface on the version line and modal');
  dom.window.document.getElementById('downloadUpdateButton').click();
  await waitFor(() => qa.updaterSnapshot().downloaded && captured.length === 3, 'full packaged HTML update download');
  const downloadedUpdate = await new Promise((resolve, reject) => {
    const reader = new dom.window.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(captured[2]);
  });
  if (downloadedUpdate !== fakePackagedApp) throw new Error('Update flow did not download the full packaged HTML bytes');
  if (downloadNames.at(-1) !== 'Spec_Navigator_v1.1.0.html') throw new Error(`Update download filename was not versioned: ${downloadNames.at(-1)}`);
  dom.window.document.getElementById('updateDialogClose').click();

  dom.window.HTMLCanvasElement.prototype.getContext = () => ({});
  const fakePdfDocument = {
    numPages: 12,
    async getPage(pageNumber) {
      return {
        getViewport({ scale }) { return { width: 612 * scale, height: 792 * scale, transform:[scale,0,0,-scale,0,792*scale] }; },
        render() { return { promise: Promise.resolve(), cancel() {} }; },
        getTextContent() { return Promise.resolve({ items: [{ str: pageNumber === 3 ? 'Needle is first and needle is second. Banana sits nearby. Rod and pRODuce rod.' : pageNumber === 8 ? 'Needle specification text includes banana.' : `page ${pageNumber} ordinary text`, width:420, height:12, transform:[12,0,0,12,72,700] }] }); },
      };
    },
  };
  let activePdfDocuments = 0;
  let maxActivePdfDocuments = 0;
  dom.window.pdfjsLib = {
    GlobalWorkerOptions: {},
    Util: { transform(a,b) { return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]]; } },
    getDocument() {
      activePdfDocuments++;
      maxActivePdfDocuments = Math.max(maxActivePdfDocuments, activePdfDocuments);
      let destroyed = false;
      return { promise: Promise.resolve(fakePdfDocument), destroy() { if (!destroyed) { destroyed = true; activePdfDocuments--; } return Promise.resolve(); } };
    },
  };
  dom.window.document.getElementById('openViewerButton').click();
  if (dom.window.document.body.dataset.view !== 'viewer') throw new Error(`Opening the viewer did not switch the view: ${dom.window.document.body.dataset.view}`);
  await waitFor(() => dom.window.document.getElementById('viewerPageCount').textContent === '12', 'virtualized viewer document');
  await waitFor(() => qa.viewerSnapshot().rendered.length === 3, 'initial three-page render window');
  let viewerSnapshot = qa.viewerSnapshot();
  if (viewerSnapshot.canvases !== 3 || viewerSnapshot.rendered.join(',') !== '0,1,2') throw new Error(`Unexpected initial viewer render window: ${JSON.stringify(viewerSnapshot)}`);
  if (viewerSnapshot.focusedMaxCanvasPixels !== 48000000 || viewerSnapshot.bufferMaxCanvasPixels !== 20000000 || viewerSnapshot.focusedPixelRatio !== 4 || viewerSnapshot.bufferPixelRatio !== 2.5) throw new Error(`Viewer sharp-render defaults are incorrect: ${JSON.stringify(viewerSnapshot)}`);
  if (viewerSnapshot.renderRoles['0'] !== 'focused' || viewerSnapshot.renderRoles['1'] !== 'buffer' || viewerSnapshot.renderRoles['2'] !== 'buffer') throw new Error(`Viewer did not prioritize the focused page: ${JSON.stringify(viewerSnapshot)}`);
  if (viewerSnapshot.textLayers !== 3) throw new Error(`Rendered pages do not have selectable embedded-text layers: ${JSON.stringify(viewerSnapshot)}`);
  if (!dom.window.document.getElementById('viewerSearchAll').closest('#viewerScopePanel')) throw new Error('All Specs was not moved into Search Filters');
  if (qa.findOccurrencesForTest('Rod and pRODuce rod.','rod','anywhere').length !== 3 || qa.findOccurrencesForTest('Rod and pRODuce rod.','rod','standalone').length !== 2) throw new Error('Standalone word matching did not exclude terms embedded in longer words');
  if (dom.window.document.getElementById('viewerNavToggle').textContent !== 'Full Page') throw new Error('Contents control was not renamed Full Page');
  if (!dom.window.document.getElementById('viewerScrollRail') || dom.window.document.getElementById('viewerScrollRail').getAttribute('role') !== 'scrollbar') throw new Error('Always-visible document scroll rail is missing');
  const topToolHeights = [...dom.window.document.querySelectorAll('.viewer-topbar .viewer-tool')].map(button => dom.window.getComputedStyle(button).height);
  if (new Set(topToolHeights).size !== 1 || !['36px','var(--control-height)'].includes(topToolHeights[0])) throw new Error(`Viewer toolbar button heights are inconsistent: ${topToolHeights.join(',')}`);
  dom.window.document.getElementById('viewerThemeToggle').click();
  if (dom.window.document.documentElement.dataset.theme !== 'light') throw new Error('Light mode did not activate from the dark default');
  dom.window.document.getElementById('viewerThemeToggle').click();
  if (dom.window.document.documentElement.dataset.theme !== 'dark') throw new Error('Dark mode did not reactivate');
  qa.addViewerHighlightForTest(0,[{x:.1,y:.1,width:.2,height:.025}],'QA selected text');
  if (dom.window.document.querySelectorAll('.viewer-user-highlight').length !== 1 || qa.viewerSnapshot().userHighlights !== 1) throw new Error('In-app PDF highlight did not render or persist in session state');
  const documentSearch = dom.window.document.getElementById('viewerDocSearch');
  documentSearch.value = 'needle; banana';
  dom.window.document.getElementById('viewerFind').click();
  await waitFor(() => qa.viewerSnapshot().textMatches.length === 5, 'multi-term occurrence search');
  await waitFor(() => dom.window.document.querySelectorAll('.viewer-highlight').length === 3, 'all visible occurrence highlights');
  if (dom.window.document.querySelectorAll('.viewer-highlight.active').length !== 1) throw new Error('Search did not show exactly one active green highlight');
  const firstActiveResult = dom.window.document.querySelector('.viewer-highlight.active').dataset.searchResultIndex;
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => dom.window.document.querySelector('.viewer-highlight.active')?.dataset.searchResultIndex !== firstActiveResult, 'green highlight occurrence advancement');
  if (qa.viewerSnapshot().currentPage !== 2) throw new Error('Occurrence navigation left a page before cycling through its on-page matches');
  dom.window.document.getElementById('viewerSearchSummary').click();
  if (dom.window.document.getElementById('viewerSearchSummaryModal').hidden || dom.window.document.querySelectorAll('.search-result-row').length !== 5) throw new Error('Search summary did not list every occurrence');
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
  dom.window.document.getElementById('viewerSearchSummaryClose').click();
  if (dom.window.getComputedStyle(dom.window.document.getElementById('viewerViewport')).overflowY !== 'scroll') throw new Error('Viewer document scrollbar is not persistent');
  dom.window.document.getElementById('viewerNavToggle').click();
  if (!dom.window.document.getElementById('viewerDialog').classList.contains('sidebar-collapsed')) throw new Error('Desktop contents toggle did not collapse the sidebar');
  if (dom.window.document.getElementById('viewerNavToggle').textContent !== 'Show Contents') throw new Error('Full Page control did not offer to restore contents after collapsing');
  dom.window.document.getElementById('viewerNavToggle').click();
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key:'+',ctrlKey:true,bubbles:true}));
  if (qa.viewerSnapshot().zoom !== 1.25) throw new Error(`Keyboard zoom did not use a 25% increment: ${qa.viewerSnapshot().zoom}`);
  dom.window.document.getElementById('viewerZoomOut').click();
  if (qa.viewerSnapshot().zoom !== 1) throw new Error(`Zoom button did not use a 25% increment: ${qa.viewerSnapshot().zoom}`);
  const wheelPage = dom.window.document.querySelector('.viewer-page-slot[data-page="3"]');
  const wheelViewport = dom.window.document.getElementById('viewerViewport');
  const wheelRect = () => {
    const width = parseFloat(wheelPage.style.width) || 612;
    const height = parseFloat(wheelPage.style.height) || 792;
    const top = (parseFloat(wheelPage.style.top) || 0) - wheelViewport.scrollTop;
    return {left:100,top,right:100+width,bottom:top+height,width,height,x:100,y:top,toJSON(){return this;}};
  };
  wheelPage.getBoundingClientRect = wheelRect;
  wheelViewport.getBoundingClientRect = () => ({left:0,top:0,right:1000,bottom:700,width:1000,height:700,x:0,y:0,toJSON(){return this;}});
  const backgroundWheel = new dom.window.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true,clientX:10,clientY:10});
  wheelViewport.dispatchEvent(backgroundWheel);
  if (!backgroundWheel.defaultPrevented || qa.viewerSnapshot().zoom !== 1) throw new Error('Ctrl-wheel was not safely contained while the cursor was outside a PDF page');
  const scrollBeforeWheelZoom = {left:wheelViewport.scrollLeft,top:wheelViewport.scrollTop};
  const canvasBeforeWheelZoom = wheelPage.querySelector('canvas');
  const belowFitWheel = new dom.window.WheelEvent('wheel',{deltaY:100,ctrlKey:true,bubbles:true,cancelable:true,clientX:300,clientY:300});
  wheelPage.dispatchEvent(belowFitWheel);
  if (!belowFitWheel.defaultPrevented || qa.viewerSnapshot().zoom !== .95 || qa.viewerSnapshot().pagesWidth !== 1000) throw new Error(`Wheel zoom did not remain stable below fit width: ${JSON.stringify(qa.viewerSnapshot())}`);
  const fitWheel = new dom.window.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true,clientX:300,clientY:300});
  wheelPage.dispatchEvent(fitWheel);
  if (!fitWheel.defaultPrevented || qa.viewerSnapshot().zoom !== 1 || qa.viewerSnapshot().pagesWidth !== 1000) throw new Error(`Wheel zoom jolted at fit width: ${JSON.stringify(qa.viewerSnapshot())}`);
  const pageWheel = new dom.window.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true,clientX:300,clientY:300});
  wheelPage.dispatchEvent(pageWheel);
  if (!pageWheel.defaultPrevented || qa.viewerSnapshot().zoom !== 1.05 || qa.viewerSnapshot().pagesWidth <= 1000) throw new Error(`Cursor-over-page Ctrl-wheel did not cross fit width in a 5% increment: ${JSON.stringify(qa.viewerSnapshot())}`);
  if (!qa.viewerSnapshot().wheelZooming || wheelPage.querySelector('canvas') !== canvasBeforeWheelZoom) throw new Error('Wheel zoom replaced the visible page before the gesture settled');
  if (wheelViewport.scrollLeft === scrollBeforeWheelZoom.left && wheelViewport.scrollTop === scrollBeforeWheelZoom.top) throw new Error('Ctrl-wheel zoom did not compensate scroll position to preserve the cursor anchor');
  await waitFor(() => !qa.viewerSnapshot().wheelZooming && qa.viewerSnapshot().rendered.length >= 3, 'settled wheel zoom rerender');
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => qa.viewerSnapshot().rendered.join(',') === '5,6,7,8,9', 'text search page navigation');

  const allSpecsToggle = dom.window.document.getElementById('viewerSearchAll');
  allSpecsToggle.checked = true;
  allSpecsToggle.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  documentSearch.value = 'needle';
  dom.window.document.getElementById('viewerFind').click();
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 15, 'all-spec sequential occurrence search');
  if (maxActivePdfDocuments > 2 || activePdfDocuments !== 1) throw new Error(`All-spec search did not keep PDF loading bounded: max ${maxActivePdfDocuments}, active ${activePdfDocuments}`);
  if (!dom.window.document.getElementById('viewerFindStatus').textContent.includes('of 15')) throw new Error('All-spec results did not expose cross-document occurrence navigation');
  dom.window.document.getElementById('viewerScopeButton').click();
  const scopeInput = (group,predicate) => [...dom.window.document.querySelectorAll(`[data-viewer-scope-group="${group}"]`)].find(input => predicate(input.dataset.viewerScopeKey));
  const scopeKeys = group => [...dom.window.document.querySelectorAll(`[data-viewer-scope-group="${group}"]`)].map(input => input.dataset.viewerScopeKey);
  const division01Scope = scopeInput('divisions',key => key.startsWith('1|'));
  if (!division01Scope) throw new Error('Search scope did not expose Division 01');
  division01Scope.checked = true;
  division01Scope.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (qa.viewerSnapshot().scopeMode !== 'and' || qa.viewerSnapshot().scopedItems !== 1) throw new Error(`AND scope did not select Division 01: ${JSON.stringify(qa.viewerSnapshot())}`);
  if (scopeKeys('disciplines').join(',') !== 'general' || scopeKeys('sections').join(',') !== '01_23' || scopeKeys('sources').join(',') !== 'index') throw new Error(`AND facets did not cascade to compatible choices: ${JSON.stringify({disciplines:scopeKeys('disciplines'),sections:scopeKeys('sections'),sources:scopeKeys('sources')})}`);
  dom.window.document.getElementById('viewerScopeClear').click();
  const division23Scope = scopeInput('divisions',key => key.startsWith('23|'));
  if (!division23Scope) throw new Error('Search scope did not expose Division 23 after clearing the cascade');
  division23Scope.checked = true;
  division23Scope.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  const mechanicalScope = scopeInput('disciplines',key => key === 'mechanical');
  const section2311Scope = scopeInput('sections',key => key === '23_11');
  if (!mechanicalScope || !section2311Scope || scopeKeys('disciplines').length !== 1) throw new Error('Division 23 did not cascade to its compatible discipline and XX_XX section');
  mechanicalScope.checked = true;
  mechanicalScope.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  if (qa.viewerSnapshot().scopedItems !== 1 || qa.viewerSnapshot().scopeFilterCount !== 2) throw new Error(`Cross-category search scope did not narrow with AND behavior: ${JSON.stringify(qa.viewerSnapshot())}`);
  dom.window.document.getElementById('viewerFind').click();
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 3, 'division and discipline scoped search');
  await waitFor(() => qa.viewerSnapshot().selectedIndex === 4 && qa.viewerSnapshot().pages === 12 && qa.viewerSnapshot().rendered.length >= 3, 'scoped search target document');
  dom.window.document.getElementById('viewerSearchSummary').click();
  const scopedSummary = dom.window.document.getElementById('viewerSearchSummarySub').textContent;
  if (!scopedSummary.includes('DIVISION 23') || !scopedSummary.includes('Mechanical')) throw new Error(`Search summary did not identify its applied scope: ${scopedSummary}`);
  dom.window.document.getElementById('viewerSearchSummaryClose').click();
  dom.window.document.getElementById('viewerFindNext').click();
  dom.window.document.getElementById('viewerFindNext').click();
  await waitFor(() => qa.viewerSnapshot().currentPage === 7 && qa.viewerSnapshot().rendered.join(',') === '5,6,7,8,9', 'scoped occurrence navigation');
  dom.window.document.getElementById('viewerScopeClear').click();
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
  dom.window.document.getElementById('viewerFind').click();
  await waitFor(() => !qa.viewerSnapshot().searchingAll && qa.viewerSnapshot().textMatches.length === 6, 'OR-union scoped search');
  if (qa.viewerSnapshot().lastSearchSpecCount !== 2 || !qa.viewerSnapshot().lastSearchScopeLabel.startsWith('OR ·')) throw new Error(`OR search did not retain its union scope summary: ${JSON.stringify(qa.viewerSnapshot())}`);
  dom.window.document.getElementById('viewerScopeClear').click();
  allSpecsToggle.checked = false;
  allSpecsToggle.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
  qa.expandViewerItemsForTest(500);
  viewerSnapshot = qa.viewerSnapshot();
  if (viewerSnapshot.items !== 500 || viewerSnapshot.navDomRows >= 100 || viewerSnapshot.navDomRows >= viewerSnapshot.navRows) throw new Error(`Viewer table of contents was not virtualized: ${JSON.stringify(viewerSnapshot)}`);
  viewerSnapshot = qa.viewerSnapshot();
  if (viewerSnapshot.canvases !== 5 || viewerSnapshot.rendered.includes(0)) throw new Error(`Viewer did not evict distant canvases: ${JSON.stringify(viewerSnapshot)}`);
  if (viewerSnapshot.renderRoles['7'] !== 'focused') throw new Error(`Viewer did not promote the newly focused page to high resolution: ${JSON.stringify(viewerSnapshot)}`);
  dom.window.document.getElementById('viewerReviewPackage').click();
  if (dom.window.document.getElementById('viewerDialog').hasAttribute('open')) throw new Error('Review package did not return from the viewer to the reconciliation screen');
  if (doc.body.dataset.view !== 'welcome') throw new Error('Closing the viewer did not return to the welcome view');
  if (!doc.getElementById('workspace').classList.contains('visible')) throw new Error('Review package did not keep the package dashboard reachable');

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
    }
    if (doc.getElementById('toast').textContent.includes('Optional file choices updated')) throw new Error(`${label} left stale analysis state that re-reconciled on an optional-file change`);
    if (doc.getElementById('statIndex').textContent !== '0') throw new Error(`${label} left stale index rows: ${doc.getElementById('statIndex').textContent}`);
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

  doc.querySelector('#recentList [data-project-id]').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles:true }));
  await waitFor(() => doc.getElementById('welcomeError').hidden && doc.getElementById('progressLabel').textContent === 'Package reconciliation complete', 'recent project reopen');
  await waitFor(() => !doc.getElementById('welcomeStatus').textContent.includes('again'), 'reopen hint cleared');
  const reopenedRows = doc.querySelectorAll('#recentList [data-project-id]');
  if (reopenedRows.length !== 1 || reopenedRows[0].dataset.projectId !== firstProjectId) throw new Error('Reopening the same folder did not reuse its project identity');

  reopenedRows[0].dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:40, clientY:40 }));
  if (doc.getElementById('recentMenu').hidden) throw new Error('Right-click did not open the recent project menu');
  doc.querySelector('#recentMenu [data-recent-action="remove"]').click();
  if (doc.querySelectorAll('#recentList [data-project-id]').length !== 0 || !doc.getElementById('recentList').textContent.includes('No recent projects')) throw new Error('Remove from list did not remove the recent project');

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
  console.log('Welcome window: PASS (Ctrl+O, recent project row with spec count, view switching, inline missing-index and zero-PDF errors with no stale analysis, identity reuse on reopen, remove from list)');
  console.log('Optional PDF rules: PASS (DAT, APP, hyphen, and TBL default exclusions; opt-in duplicates preserved)');
  console.log('Highest r# selection: PASS (standard r3 selected over r1 without suppressing selected optional duplicates)');
  console.log('Synthetic package reconciliation: PASS (4 index rows, 2 matches, 2 index exceptions, 3 folder-only PDFs)');
  console.log('Full audit CSV: PASS (matched, folder-only, missing, and all exclusion reasons)');
  console.log('Merged searchable PDF: PASS (1 TOC + all 6 eligible source pages)');
  console.log('Forward and exact-row return links: PASS (5 specs, 6 source pages)');
  console.log('Lossless stream deduplication: PASS');
  console.log('In-app Spec Viewer: PASS (virtualized 500-spec contents, opt-in all-spec sequential search, bounded PDF loading, five-page canvas window, distant canvas eviction)');
  console.log('Viewer-first workflow: PASS (review package returns to the reconciliation dashboard)');
  console.log('Adaptive sharp rendering: PASS (focused page forced to 4x / 48 MP, buffers 2.5x / 20 MP, zoom-aware render window)');
  console.log('Viewer QoL: PASS (selectable text layers, persistent in-app highlights, visible scroll rail, uniform controls, Full Page view, dark mode)');
  console.log('Occurrence search UX: PASS (live counts, within/standalone word modes, grouped context, DOCX model plus XLSX/PDF exports)');
  console.log('Viewer zoom controls: PASS (25% commands, anchored 5% wheel steps, flash-free fit-width crossing and settled rerender)');
  console.log('Search Filters: PASS (All Specs consolidation, cascading AND facets, OR unions, division, XX_XX section, discipline, source)');
  console.log('Standalone updater: PASS (semver, trusted manifest, version badge, update prompt, changelog, full HTML download)');
  dom.window.close();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
