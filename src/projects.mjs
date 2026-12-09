export const MAX_RECENT_PROJECTS = 10;

export function createProjectId() {
  return globalThis.crypto.randomUUID();
}

export function upsertRecentProject(list, entry) {
  const rest = (Array.isArray(list) ? list : []).filter((item) => item && item.projectId !== entry.projectId);
  return [entry, ...rest].slice(0, MAX_RECENT_PROJECTS);
}

export function removeRecentProject(list, projectId) {
  return (Array.isArray(list) ? list : []).filter((item) => item && item.projectId !== projectId);
}

export function findRecentByPath(list, path) {
  if (!path || !Array.isArray(list)) return null;
  return list.find((item) => item && item.path === path) || null;
}

// Every project ever opened (newest first), so one that left the 10-entry recents list keeps its
// projectId (and with it its highlights, sync record and session) when it is opened again.
export const MAX_KNOWN_PROJECTS = 200;

export function upsertKnownProject(list, entry) {
  const known = { projectId: entry.projectId, sourceType: entry.sourceType, path: entry.path };
  const rest = (Array.isArray(list) ? list : []).filter((item) => item && item.projectId !== entry.projectId);
  return [known, ...rest].slice(0, MAX_KNOWN_PROJECTS);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// A project's restore point: the open spec's path, its zero-based page and the zoom (a pdf.js scale or
// a fit preset). Returns null without a path.
export function normalizeSession(value) {
  if (!isPlainObject(value) || typeof value.pdfPath !== 'string' || !value.pdfPath) return null;
  const page = Number.isInteger(value.page) && value.page > 0 ? value.page : 0;
  const scale = value.scale;
  const session = { pdfPath: value.pdfPath, page };
  if ((typeof scale === 'number' && Number.isFinite(scale) && scale > 0) || (typeof scale === 'string' && scale)) session.scale = scale;
  return session;
}

const LEGACY_SESSION_KEYS = ['pdfPath', 'page', 'scale', 'zoom'];

// One-time upgrade of stored preferences: seeds the identity registry from the recents list and moves the
// single restore slot (viewer.pdfPath/page/scale, plus v1.0.4's fit-relative `zoom`) to the last opened
// project. With no recent project the slot waits in `pendingSession` for the first project that has the file.
export function migrateProjectPreferences(prefs) {
  const next = { ...prefs };
  const recents = (Array.isArray(prefs.recentProjects) ? prefs.recentProjects : []).filter((entry) => entry && typeof entry.projectId === 'string' && entry.projectId);
  if (!Array.isArray(next.knownProjects)) {
    next.knownProjects = recents.reduceRight((list, entry) => upsertKnownProject(list, { projectId: entry.projectId, sourceType: entry.sourceType === 'zip' ? 'zip' : 'folder', path: String(entry.path || '') }), []);
  }
  const viewer = isPlainObject(prefs.viewer) ? prefs.viewer : null;
  if (!viewer || !LEGACY_SESSION_KEYS.some((key) => key in viewer)) return next;
  const { pdfPath, page, scale, zoom: _legacyZoom, ...rest } = viewer;
  next.viewer = rest;
  const sessions = isPlainObject(prefs.sessions) ? { ...prefs.sessions } : {};
  const session = normalizeSession({ pdfPath, page, scale });
  const target = recents[0]?.projectId || '';
  if (session && target && !sessions[target]) sessions[target] = session;
  else if (session && !target) next.pendingSession = session;
  next.sessions = sessions;
  return next;
}

const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;

export function formatLastOpened(timestamp, now = Date.now()) {
  const time = Number(timestamp);
  if (!Number.isFinite(time) || time <= 0) return '';
  const elapsed = Math.max(0, now - time);
  if (elapsed < MINUTE_MS) return 'Just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  const opened = new Date(time);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  if (time >= startOfToday) return `${Math.floor(elapsed / HOUR_MS)} hr ago`;
  if (time >= startOfYesterday) return 'Yesterday';
  const options = opened.getFullYear() === today.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' };
  return opened.toLocaleDateString(undefined, options);
}
