const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build an uncompressed ZIP from file bytes verified by the caller. */
export function buildStoredZip(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 0xfffe) throw new Error("The ZIP file list is invalid.");
  const parts = [], central = [], names = new Set();
  const encoder = new TextEncoder();
  let offset = 0;
  for (const entry of entries) {
    const path = entry?.name;
    const segments = typeof path === "string" && path.split("/");
    if (!(entry?.bytes instanceof Uint8Array) || !segments || path.length > 240 ||
        !segments.every(segment => /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(segment) && !segment.endsWith(".")) ||
        names.has(path.toLowerCase())) throw new Error("A ZIP filename or file is invalid.");
    const name = encoder.encode(path);
    const size = entry.bytes.length;
    if (offset + size + 30 + name.length >= 0xffffffff) throw new Error("The ZIP exceeds its size limit.");
    names.add(path.toLowerCase());
    const crc = crc32(entry.bytes);

    const local = new Uint8Array(30);
    const localHeader = new DataView(local.buffer);
    localHeader.setUint32(0, 0x04034b50, true);
    localHeader.setUint16(4, 20, true);
    localHeader.setUint16(6, 0x0800, true);
    localHeader.setUint16(12, 33, true);
    localHeader.setUint32(14, crc, true);
    localHeader.setUint32(18, size, true);
    localHeader.setUint32(22, size, true);
    localHeader.setUint16(26, name.length, true);

    const directory = new Uint8Array(46);
    const directoryHeader = new DataView(directory.buffer);
    directoryHeader.setUint32(0, 0x02014b50, true);
    directoryHeader.setUint16(4, 20, true);
    directoryHeader.setUint16(6, 20, true);
    directoryHeader.setUint16(8, 0x0800, true);
    directoryHeader.setUint16(14, 33, true);
    directoryHeader.setUint32(16, crc, true);
    directoryHeader.setUint32(20, size, true);
    directoryHeader.setUint32(24, size, true);
    directoryHeader.setUint16(28, name.length, true);
    directoryHeader.setUint32(42, offset, true);

    parts.push(local, name, entry.bytes);
    central.push(directory, name);
    offset += local.length + name.length + size;
  }

  const directorySize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endHeader = new DataView(end.buffer);
  endHeader.setUint32(0, 0x06054b50, true);
  endHeader.setUint16(8, entries.length, true);
  endHeader.setUint16(10, entries.length, true);
  endHeader.setUint32(12, directorySize, true);
  endHeader.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
