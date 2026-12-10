export function migrateTheme(prefs) {
  if (prefs.themeMigratedV2 === true) return { ...prefs };
  return { ...prefs, theme: 'dark', themeMigratedV2: true };
}

export function resolveTheme(pref, systemPrefersDark) {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref === 'light' ? 'light' : 'dark';
}
