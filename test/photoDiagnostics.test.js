import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectPhoto } from '../src/telegram/photoDiagnostics.js';

test('photo diagnostics identify JPEG dimensions and suspicious missing terminal marker', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-probe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'photo.jpg');
  // A synthetic SOF segment, sufficient for a header probe, not a decoded image.
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 100, 8, 52, 1, 1, 0x11, 0]);
  await fs.writeFile(file, Buffer.concat([header, Buffer.from([0xff, 0xd9])]));
  const valid = await inspectPhoto(file);
  assert.equal(valid.format, 'jpeg');
  assert.equal(valid.width, 2100);
  assert.equal(valid.height, 100);
  assert.deepEqual(valid.issues, ['photo_aspect_ratio_exceeded']);
  await fs.writeFile(file, header);
  assert.ok((await inspectPhoto(file)).issues.includes('jpeg_missing_terminal_eoi'));
});

test('photo diagnostics report actual format and dimensions independently of extension', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-probe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'photo.jpg');
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12);
  png.writeUInt32BE(6000, 16);
  png.writeUInt32BE(5000, 20);
  await fs.writeFile(file, png);
  const result = await inspectPhoto(file);
  assert.equal(result.format, 'png');
  assert.deepEqual(result.issues, ['photo_dimensions_exceeded']);
  await fs.writeFile(file, 'not a photo');
  assert.ok((await inspectPhoto(file)).issues.includes('unknown_photo_format'));
});
