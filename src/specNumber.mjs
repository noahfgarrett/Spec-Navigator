export function formatSpecNumber(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/_/g, ' ').trim();
}

export function specNumberDigits(value) {
  return String(value).replace(/\D/g, '');
}

export function specMatchesQuery(specNumber, query) {
  const queryDigits = specNumberDigits(query);
  if (queryDigits.length < 2) return false;
  return specNumberDigits(specNumber).startsWith(queryDigits);
}
