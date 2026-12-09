// Change detection for synced folders (spec §5.5). A snapshot records, per spec key, the file the
// reconciliation selected for it; comparing two snapshots tells which specs got a new file.
//
// SnapshotEntry = {filename: string, size: number, mtime: number, rev: string}
// Snapshot = Record<string, SnapshotEntry>, keyed by spec number (the app's spec key).

export function buildSnapshot(items) {
  const snapshot = {};
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.specNumber) continue;
    snapshot[String(item.specNumber)] = {
      filename:String(item.filename ?? ''),
      size:Number(item.size) || 0,
      mtime:Number(item.mtime) || 0,
      rev:String(item.rev ?? '')
    };
  }
  return snapshot;
}

function sameFile(previous, next) {
  return Boolean(previous) && typeof previous === 'object'
    && previous.filename === next.filename && previous.size === next.size && previous.mtime === next.mtime;
}

// A spec is updated when its selected file differs (filename, size or mtime) or its number is new.
// Specs that disappeared are reported as removed, never as updated. No previous snapshot (the first
// scan of a project) flags nothing.
export function diffSnapshots(prev, next) {
  if (!prev || typeof prev !== 'object') return {updated:[], removed:[]};
  const current = next && typeof next === 'object' ? next : {};
  const updated = Object.keys(current).filter(key => !sameFile(prev[key], current[key]));
  const removed = Object.keys(prev).filter(key => !Object.hasOwn(current, key));
  return {updated, removed};
}

// The persisted unseen set after a scan. Rule-change rescans ({flag: false}) leave it as it was;
// content scans add the updated specs and drop the ones that were removed.
export function nextUnseen(unseen, diff, opts) {
  const base = Array.isArray(unseen) ? unseen.filter(key => typeof key === 'string' && key) : [];
  if (!opts?.flag) return [...base];
  const removed = new Set(Array.isArray(diff?.removed) ? diff.removed : []);
  const updated = Array.isArray(diff?.updated) ? diff.updated : [];
  return [...new Set([...base.filter(key => !removed.has(key)), ...updated])];
}
