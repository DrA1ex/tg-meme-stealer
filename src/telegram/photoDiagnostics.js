import fs from 'node:fs/promises';

// This is a bounded header inspection, not a full image decoder. Unknown or
// suspicious formats are reported rather than rejected solely by this probe.
export async function inspectPhoto(filePath) {
  const file = await fs.open(filePath, 'r');
  try {
    const { size: bytes } = await file.stat();
    const header = Buffer.alloc(Math.min(bytes, 256 * 1024));
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const data = header.subarray(0, bytesRead);
    const result = { bytes, format: 'unknown', width: null, height: null, issues: [] };
    if (data.length >= 2 && data[0] === 0xff && data[1] === 0xd8) {
      result.format = 'jpeg';
      const dimensions = jpegDimensions(data);
      if (dimensions) Object.assign(result, dimensions);
      if (bytes >= 2) {
        const tail = Buffer.alloc(2);
        await file.read(tail, 0, 2, bytes - 2);
        // JPEGs can contain trailing data, so a missing terminal marker is
        // advisory, not proof of truncation.
        if (tail[0] !== 0xff || tail[1] !== 0xd9) result.issues.push('jpeg_missing_terminal_eoi');
      }
    } else if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
        data.toString('ascii', 12, 16) === 'IHDR') {
      result.format = 'png';
      result.width = data.readUInt32BE(16);
      result.height = data.readUInt32BE(20);
    } else if (data.length >= 10 && /^(GIF87a|GIF89a)$/.test(data.toString('ascii', 0, 6))) {
      result.format = 'gif';
      result.width = data.readUInt16LE(6);
      result.height = data.readUInt16LE(8);
    } else if (data.length >= 16 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
      result.format = 'webp';
      const chunk = data.toString('ascii', 12, 16);
      if (chunk === 'VP8X' && data.length >= 30) {
        result.width = 1 + data.readUIntLE(24, 3);
        result.height = 1 + data.readUIntLE(27, 3);
      } else if (chunk === 'VP8L' && data.length >= 25 && data[20] === 0x2f) {
        const bits = data.readUInt32LE(21);
        result.width = 1 + (bits & 0x3fff);
        result.height = 1 + ((bits >>> 14) & 0x3fff);
      } else if (chunk === 'VP8 ' && data.length >= 30 && data[23] === 0x9d && data[24] === 1 && data[25] === 0x2a) {
        result.width = data.readUInt16LE(26) & 0x3fff;
        result.height = data.readUInt16LE(28) & 0x3fff;
      }
    }
    if (result.format === 'unknown') result.issues.push('unknown_photo_format');
    if (!result.width || !result.height) result.issues.push('dimensions_unavailable');
    else {
      if (result.width + result.height > 10000) result.issues.push('photo_dimensions_exceeded');
      if (Math.max(result.width, result.height) > Math.min(result.width, result.height) * 20) result.issues.push('photo_aspect_ratio_exceeded');
    }
    if (bytes > 10 * 1024 * 1024) result.issues.push('photo_size_exceeded');
    if (!bytes) result.issues.push('empty_photo');
    return result;
  } finally {
    await file.close();
  }
}

function jpegDimensions(data) {
  let offset = 2;
  while (offset < data.length) {
    if (data[offset++] !== 0xff) break;
    while (offset < data.length && data[offset] === 0xff) offset += 1;
    const marker = data[offset++];
    if (marker === 0xd9 || marker === 0xda || marker === undefined) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > data.length) break;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
      return { height: data.readUInt16BE(offset + 3), width: data.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  return null;
}
