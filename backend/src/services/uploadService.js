import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { config } from '../config/env.js';
import { badRequest } from '../utils/errors.js';

export const UPLOAD_KINDS = ['avatars', 'options', 'clubs', 'events', 'competitions'];

// Memory storage: the buffer is inspected before anything touches the disk.
export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxBytes, files: 1, fields: 5, parts: 8 }
}).single('file');

/**
 * Identifies the real image type from its magic bytes. The client-supplied filename and
 * Content-Type are ignored. SVG and every other format are rejected on purpose.
 */
export function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/** Validates and stores the uploaded buffer. Returns the public path, e.g. /uploads/avatars/<32 hex>.png */
export async function saveImage(file, kind) {
  if (!UPLOAD_KINDS.includes(kind)) throw badRequest('invalid_upload', 'Unknown upload type.');
  if (!file?.buffer?.length) throw badRequest('file_required', 'An image file is required.');
  const type = detectImageType(file.buffer);
  if (!type) throw badRequest('invalid_image', 'Only JPEG, PNG and WebP images are allowed.');

  const dir = path.join(config.uploads.root, kind);
  await fs.mkdir(dir, { recursive: true });
  const name = `${crypto.randomBytes(16).toString('hex')}.${type.ext}`;
  const target = path.join(dir, name);
  // name is generated here (never from the client) so path traversal is impossible; double-check anyway.
  if (path.dirname(target) !== dir) throw badRequest('invalid_upload', 'Invalid upload path.');
  await fs.writeFile(target, file.buffer, { flag: 'wx', mode: 0o644 });
  return `${config.uploads.urlPrefix}/${kind}/${name}`;
}

/** Best-effort removal of a file previously saved by saveImage. */
export async function removeImage(publicPath) {
  if (!publicPath || !/^\/uploads\/[a-z]+\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(publicPath)) return;
  const relative = publicPath.slice(config.uploads.urlPrefix.length + 1);
  const target = path.resolve(config.uploads.root, relative);
  if (!target.startsWith(path.resolve(config.uploads.root) + path.sep)) return;
  try {
    await fs.unlink(target);
  } catch {
    // already gone
  }
}
