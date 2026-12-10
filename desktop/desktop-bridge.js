import { basename as pathBasename, join } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { readDir, readFile, stat, watch } from '@tauri-apps/plugin-fs';
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';

let pendingUpdate = null;

function mimeType(name) {
  const extension = String(name || '').split('.').pop().toLowerCase();
  return ({
    pdf:'application/pdf', xls:'application/vnd.ms-excel',
    xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    zip:'application/zip'
  })[extension] || 'application/octet-stream';
}

function isNotFound(error) {
  return /not found|no such file|cannot find|os error [23]\b/i.test(String(error?.message || error || ''));
}

function timeOf(value) {
  const time = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(time) && time > 0 ? time : 0;
}

// Lists a folder tree with stat only (bytes are read when a spec opens). Each `join`/`stat` is an IPC
// round trip, so a directory's entries are resolved concurrently, then kept in listing order.
async function collectFiles(rootPath, currentPath, relativeParent, output) {
  const entries = (await readDir(currentPath)).filter(entry => !entry.isSymlink && (entry.isDirectory || entry.isFile));
  const resolved = await Promise.all(entries.map(async entry => {
    const absolutePath = await join(currentPath, entry.name);
    let details = null;
    // A file deleted between readDir and stat (OneDrive replacing it) is skipped, not a failed scan.
    if (entry.isFile) {
      try { details = await stat(absolutePath); }
      catch (error) { if (isNotFound(error)) return null; throw error; }
    }
    return {entry, absolutePath, details};
  }));
  for (const {entry, absolutePath, details} of resolved.filter(Boolean)) {
    const relativePath = relativeParent ? `${relativeParent}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      await collectFiles(rootPath, absolutePath, relativePath, output);
      continue;
    }
    output.push({
      name:entry.name,
      size:Number(details.size || 0),
      lastModified:timeOf(details.mtime),
      type:mimeType(entry.name),
      __relativePath:relativePath,
      arrayBuffer:async () => {
        const bytes = await readFile(absolutePath);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
    });
  }
  return output;
}

async function chooseFolder(defaultPath = '') {
  const selected = await open({
    title:'Choose a Spec Navigator project folder',
    directory:true,
    recursive:true,
    multiple:false,
    defaultPath:defaultPath || undefined
  });
  if (!selected || Array.isArray(selected)) return null;
  return {__desktopDirectory:true, path:selected, name:await pathBasename(selected)};
}

async function chooseZip(defaultPath = '') {
  const selected = await open({
    title:'Choose a Spec Navigator project ZIP',
    directory:false,
    multiple:false,
    defaultPath:defaultPath || undefined,
    filters:[{name:'ZIP archive', extensions:['zip']}]
  });
  if (!selected || Array.isArray(selected)) return null;
  return {path:selected, name:await pathBasename(selected)};
}

async function readZipFile(path) {
  const bytes = await readFile(path);
  return {name:await pathBasename(path), bytes};
}

async function readDirectory(path) {
  const name = await pathBasename(path);
  return collectFiles(path, path, name, []);
}

// A missing path (folder moved, OneDrive not running) resolves {exists:false}; other failures reject.
async function statPath(path) {
  try {
    const details = await stat(path);
    return {exists:true, mtime:timeOf(details.mtime), size:Number(details.size || 0)};
  } catch (error) {
    if (isNotFound(error)) return {exists:false, mtime:0, size:0};
    throw error;
  }
}

// Reads (opening a PDF, OneDrive hydrating a file) can raise access events; they are not changes.
function isAccessEvent(event) {
  return Boolean(event?.type && typeof event.type === 'object' && 'access' in event.type);
}

// Recursive, debounced by the plugin (500 ms); the app debounces again before it rescans.
// Resolves to a function that stops watching and returns a promise, so a failure reaches the caller's catch.
async function watchDirectory(path, onChange) {
  const unwatch = await watch(path, event => { if (!isAccessEvent(event)) onChange(); }, {recursive:true, delayMs:500});
  return () => Promise.resolve().then(() => unwatch());
}

async function checkForUpdate() {
  pendingUpdate = await check();
  if (!pendingUpdate) return null;
  return {
    version:pendingUpdate.version,
    date:pendingUpdate.date || '',
    body:pendingUpdate.body || ''
  };
}

async function installUpdate() {
  if (!pendingUpdate) pendingUpdate = await check();
  if (!pendingUpdate) throw new Error('No desktop update is currently available.');
  await pendingUpdate.downloadAndInstall();
  await relaunch();
}

const appWindow = getCurrentWindow();

globalThis.__SPEC_NAVIGATOR_DESKTOP__ = Object.freeze({
  window:Object.freeze({
    minimize:() => appWindow.minimize(),
    toggleMaximize:() => appWindow.toggleMaximize(),
    close:() => appWindow.close(),
    startDragging:() => appWindow.startDragging(),
    setTitle:title => appWindow.setTitle(String(title))
  }),
  basename:path => String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Project folder',
  chooseFolder,
  chooseZip,
  readDirectory,
  readZipFile,
  statPath,
  watchDirectory,
  checkForUpdate,
  installUpdate
});
