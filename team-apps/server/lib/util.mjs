export const isoNow = () => new Date().toISOString();

export function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function toIso(value) {
  const time = typeof value === 'number' ? value : Date.parse(value ?? '');
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Compares dotted version strings number by number: 1.10 is newer than 1.9.
export function compareVersions(a, b) {
  const left = String(a ?? '').split('.');
  const right = String(b ?? '').split('.');
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const order = (left[index] ?? '0').localeCompare(right[index] ?? '0', 'en', { numeric: true });
    if (order) return Math.sign(order);
  }
  return 0;
}
