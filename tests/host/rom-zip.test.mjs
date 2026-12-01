// ZIP support for the ROM screen: players may download the dump inside a zip.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { extractRomFromZip, pickRomEntry, listZipEntries } from '../../web/rom-zip.mjs';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const raw = Buffer.from(file.data);
    const stored = file.method === 0;
    const data = stored ? raw : zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(file.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0, 8);
    entry.writeUInt16LE(file.method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const centralStart = offset;
  const centralData = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralData.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return new Uint8Array(Buffer.concat([...chunks, centralData, eocd]));
}

const ROM = new Uint8Array(1048576).map((_, index) => index & 0xff);

test('extracts a stored .gen from a zip', async () => {
  const zip = makeZip([{ name: 'Dune - The Battle for Arrakis (USA).gen', data: ROM, method: 0 }]);
  const found = await extractRomFromZip(zip);
  assert.equal(found.name, 'Dune - The Battle for Arrakis (USA).gen');
  assert.equal(found.bytes.length, ROM.length);
  assert.deepEqual(found.bytes.subarray(0, 8), ROM.subarray(0, 8));
});

test('extracts a deflated .md and ignores __MACOSX and other files', async () => {
  const zip = makeZip([
    { name: 'readme.txt', data: Buffer.from('hello'), method: 8 },
    { name: '__MACOSX/._Dune.bin', data: Buffer.from('junk'), method: 0 },
    { name: 'roms/Dune (USA).md', data: ROM, method: 8 },
  ]);
  const entries = listZipEntries(zip);
  assert.equal(entries.length, 3);
  assert.equal(pickRomEntry(entries)?.name, 'roms/Dune (USA).md');
  const found = await extractRomFromZip(zip);
  assert.equal(found.name, 'Dune (USA).md');
  assert.equal(found.bytes.length, 1048576);
});

test('prefers the exact 1 MiB USA dump over smaller ROM-looking files', async () => {
  const zip = makeZip([
    { name: 'small.bin', data: Buffer.alloc(4096, 1), method: 0 },
    { name: 'Dune.gen', data: ROM, method: 8 },
  ]);
  const found = await extractRomFromZip(zip);
  assert.equal(found.bytes.length, 1048576);
});

test('rejects archives without a ROM and non-zip data', async () => {
  await assert.rejects(extractRomFromZip(makeZip([{ name: 'notes.txt', data: Buffer.from('x'), method: 0 }])), /no \.gen/);
  await assert.rejects(extractRomFromZip(new Uint8Array(100)), /not a zip/);
});
