import * as bplist from 'bplist-parser';
import * as xml from 'plist';

// A pairing file or an IPA can point thousands of times at one long value, and every reference
// is a new copy. Real property lists stay far below both limits.
bplist.setMaxExpandedObjectCount(20_000);
bplist.setMaxObjectSize(16 * 1024);

// Returns the root dictionary, or null when the data is not a readable property list.
export function readPlist(buffer) {
  try {
    let value;
    if (buffer.subarray(0, 8).toString('latin1') === 'bplist00') {
      value = bplist.parseBuffer(buffer)[0];
    } else {
      const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
      const body = source.replace(/<!DOCTYPE plist PUBLIC[^<>]*>/i, '');
      if (/<!ENTITY|SYSTEM\s+["']|PUBLIC\s+["']/i.test(body)) return null;
      value = xml.parse(source);
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
