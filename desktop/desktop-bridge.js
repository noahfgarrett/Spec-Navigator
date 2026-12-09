import { basename as pathBasename, join } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { readDir, readFile, stat } from '@tauri-apps/plugin-fs';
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

async function collectFiles(rootPath, currentPath, relativeParent, output) {
  const entries = await readDir(currentPath);
  for (const entry of entries) {
    if (entry.isSymlink) continue;
    const absolutePath = await join(currentPath, entry.name);
    const relativePath = relativeParent ? `${relativeParent}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      await collectFiles(rootPath, absolutePath, relativePath, output);
    } else if (entry.isFile) {
      const details = await stat(absolutePath);
      output.push({
        name:entry.name,
        size:Number(details.size || 0),
        type:mimeType(entry.name),
        __relativePath:relativePath,
        arrayBuffer:async () => {
          const bytes = await readFile(absolutePath);
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        }
      });
    }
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
    startDragging:() => appWindow.startDragging()
  }),
  basename:path => String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Project folder',
  chooseFolder,
  chooseZip,
  readDirectory,
  readZipFile,
  checkForUpdate,
  installUpdate
});
