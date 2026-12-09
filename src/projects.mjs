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
