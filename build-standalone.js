const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = __dirname;
let html = fs.readFileSync(path.join(root, 'spec-navigator.template.html'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const changelog = JSON.parse(fs.readFileSync(path.join(root, 'changelog.json'), 'utf8'));
if (!Array.isArray(changelog) || !changelog.length || changelog[0].version !== pkg.version) {
  throw new Error('The first changelog entry must match package.json version.');
}
html = html.replaceAll('__SPEC_NAVIGATOR_APP_VERSION__', pkg.version);
html = html.replace('/*__SPEC_NAVIGATOR_CHANGELOG__*/', JSON.stringify(changelog));
const libraries = {
  '/*__JSZIP__*/': path.join(root, 'node_modules/jszip/dist/jszip.min.js'),
  '/*__XLSX__*/': path.join(root, 'node_modules/xlsx/dist/xlsx.full.min.js'),
  '/*__PDFLIB__*/': path.join(root, 'node_modules/pdf-lib/dist/pdf-lib.min.js'),
  '/*__PAKO__*/': path.join(root, 'node_modules/pako/dist/pako.min.js'),
};

for (const [marker, source] of Object.entries(libraries)) {
  const code = fs.readFileSync(source, 'utf8').replace(/<\/script/gi, '<\\/script');
  if (!html.includes(marker)) throw new Error(`Missing template marker: ${marker}`);
  html = html.replace(marker, () => code);
}

const pdfBundles = {
  '/*__PDFJS__*/': {
    entry: path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'),
    globalName: 'pdfjsLib'
  },
  '/*__PDFJS_WORKER__*/': {
    entry: path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'),
    globalName: 'pdfjsWorker'
  },
  // Reads its core dependencies from globalThis.pdfjsLib, so the template places it after /*__PDFJS__*/.
  '/*__PDFJS_VIEWER__*/': {
    entry: path.join(root, 'node_modules/pdfjs-dist/legacy/web/pdf_viewer.mjs'),
    globalName: 'pdfjsViewer'
  }
};

for (const [marker, options] of Object.entries(pdfBundles)) {
  const result = esbuild.buildSync({
    entryPoints:[options.entry],
    bundle:true,
    format:'iife',
    globalName:options.globalName,
    platform:'browser',
    target:'es2021',
    minify:true,
    write:false
  });
  const code = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  if (!html.includes(marker)) throw new Error(`Missing template marker: ${marker}`);
  html = html.replace(marker, () => code);
}

// Scope pdf_viewer.css to the viewer container so its generic selectors (.page, .textLayer,
// [data-main-rotation]...) cannot touch the rest of the app. `:root` custom-property blocks
// move onto the container itself. Relative image URLs are dropped: the app is one offline
// file and must not request images/*.svg|gif that do not exist next to it.
const VIEWER_CSS_SCOPE = '#viewerViewport';

function splitSelectors(prelude) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of prelude) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function scopeCssBlock(css, scope) {
  let out = '';
  let index = 0;
  while (index < css.length) {
    const open = css.indexOf('{', index);
    if (open < 0) { out += css.slice(index); break; }
    let depth = 1;
    let close = open + 1;
    while (close < css.length && depth) {
      if (css[close] === '{') depth++;
      else if (css[close] === '}') depth--;
      close++;
    }
    if (depth) throw new Error('Unbalanced braces in pdf_viewer.css');
    const prelude = css.slice(index, open).trim();
    const body = css.slice(open + 1, close - 1);
    if (prelude.startsWith('@media') || prelude.startsWith('@supports')) {
      out += `${prelude}{${scopeCssBlock(body, scope)}}\n`;
    } else if (prelude.startsWith('@')) {
      throw new Error(`Unhandled at-rule in pdf_viewer.css: ${prelude}`);
    } else {
      const selectors = splitSelectors(prelude).map(selector => selector === ':root' ? scope : `${scope} ${selector}`);
      out += `${selectors.join(',')}{${body}}\n`;
    }
    index = close;
  }
  return out;
}

function scopedViewerCss() {
  const source = fs.readFileSync(path.join(root, 'node_modules/pdfjs-dist/legacy/web/pdf_viewer.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\((['"]?)images\/[^)]*\)/g, 'none')
    // pdf.js sets this one on <html> at runtime; a container-level default would shadow it.
    .replace(/--viewer-container-height:0;/g, '');
  return scopeCssBlock(source, VIEWER_CSS_SCOPE).replace(/<\/style/gi, '<\\/style');
}

const viewerCssMarker = '/*__PDFJS_VIEWER_CSS__*/';
if (!html.includes(viewerCssMarker)) throw new Error(`Missing template marker: ${viewerCssMarker}`);
html = html.replace(viewerCssMarker, () => scopedViewerCss());

const moduleMarker = '/*__SPEC_NAVIGATOR_MODULES__*/';
const moduleResult = esbuild.buildSync({
  entryPoints:[path.join(root, 'src/index.mjs')],
  bundle:true,
  format:'iife',
  globalName:'SpecNav',
  platform:'browser',
  target:'es2021',
  minify:true,
  write:false
});
const moduleCode = moduleResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
if (!html.includes(moduleMarker)) throw new Error(`Missing template marker: ${moduleMarker}`);
html = html.replace(moduleMarker, () => moduleCode);

const output = path.join(root, 'Spec_Navigator.html');
fs.writeFileSync(output, html);
console.log(`${output}\n${fs.statSync(output).size} bytes`);
