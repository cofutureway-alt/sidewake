const MAX_LENGTH = 180;

export function sanitizeFileName(value, fallback = 'app.ipa') {
  const base = String(value ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!base) return fallback;
  if (base.length <= MAX_LENGTH) return base;
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(base)?.[0] ?? '';
  return base.slice(0, MAX_LENGTH - extension.length) + extension;
}

const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

// Node hands header bytes over as latin1, while many servers send UTF-8 in a plain filename.
function fromHeaderBytes(value) {
  const utf8 = Buffer.from(value, 'latin1').toString('utf8');
  return utf8.includes('\ufffd') ? value : utf8;
}

export function fileNameFrom(disposition, url) {
  const header = disposition ?? '';
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)'[^']*'([^;]+)/.exec(header)?.[1];
  const quoted = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(header)?.[1]?.replace(/\\(.)/g, '$1');
  const token = /filename\s*=\s*([^";\s]+)/i.exec(header)?.[1];
  const plain = quoted ?? token;
  const fromHeader = (extended && decode(extended.trim())) || (plain && fromHeaderBytes(plain));
  const path = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  return sanitizeFileName(fromHeader || decode(path) || path);
}
