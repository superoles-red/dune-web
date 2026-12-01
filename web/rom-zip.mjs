// Minimal ZIP reader for the ROM screen: the player may have the dump inside a
// downloaded .zip archive. Only the first plausible Sega Genesis ROM entry is
// extracted (stored or deflate-raw); no other archive features are needed.
const ROM_EXTENSIONS = /\.(gen|bin|md|rom)$/i;
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;

function findEndOfCentralDirectory(view) {
  const minimum = Math.max(0, view.byteLength - 0xffff - 22);
  for (let offset = view.byteLength - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset;
  }
  return -1;
}

function decodeName(bytes) {
  try { return new TextDecoder('utf-8').decode(bytes); } catch { return new TextDecoder('latin1').decode(bytes); }
}

async function inflateRaw(data) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('deflate-raw is not supported by this browser');
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** List file entries from a ZIP archive (central directory only). */
export function listZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) throw new Error('not a zip archive');
  const count = view.getUint16(eocd + 10, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (!count || directoryOffset >= bytes.length) throw new Error('empty zip archive');
  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decodeName(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function isRomEntry(entry) {
  const name = entry.name.replace(/\\/g, '/');
  if (name.endsWith('/') || /(^|\/)__MACOSX\//.test(name)) return false;
  return ROM_EXTENSIONS.test(name) && entry.uncompressedSize > 0 && entry.uncompressedSize <= MAX_ENTRY_BYTES;
}

/** Pick the most plausible ROM entry: exact 1 MiB (USA dump) first, then the largest. */
export function pickRomEntry(entries) {
  const candidates = entries.filter(isRomEntry);
  if (!candidates.length) return null;
  const exact = candidates.find((entry) => entry.uncompressedSize === 1048576);
  if (exact) return exact;
  return candidates.sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0];
}

/** Extract one ROM entry from a ZIP archive. Returns { name, bytes }. */
export async function extractRomFromZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entry = pickRomEntry(listZipEntries(bytes));
  if (!entry) throw new Error('zip has no .gen/.bin/.md/.rom file');
  if (entry.localOffset + 30 > bytes.length || view.getUint32(entry.localOffset, true) !== 0x04034b50) {
    throw new Error('damaged zip archive');
  }
  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  let data;
  if (entry.method === 0) data = compressed;
  else if (entry.method === 8) data = await inflateRaw(compressed);
  else throw new Error(`unsupported zip compression method ${entry.method}`);
  const name = entry.name.replace(/\\/g, '/').split('/').pop();
  return { name, bytes: data };
}
