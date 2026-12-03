// Completion photos: validate, re-encode, store.
//
// Every upload is decoded and re-encoded as WebP. That does three things:
// it rejects anything that isn't really an image, it strips all metadata
// (phone photos carry the GPS position they were taken at, often someone's
// home), and it caps the size we store and serve.
//
// Storage is behind a small interface (put / read / remove). Local disk works
// for development and a single server. With several servers or hosts, add an
// S3/R2 implementation of the same three methods and pick it in createPhotoStore.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
// Formats we accept as input. heif here means AVIF: the prebuilt sharp can't
// decode iPhone HEIC (HEVC). iOS Safari converts HEIC to JPEG for us when the
// file input doesn't list image/heic, which ours doesn't.
const ACCEPTED = new Set(['jpeg', 'png', 'webp', 'heif']);
const SIZES = { full: 1600, thumb: 400 };

export class PhotoError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
  }
}

// A decompression bomb is a small file that decodes to a huge image.
// 40 megapixels covers any phone camera.
const MAX_PIXELS = 40_000_000;

/** Decode, auto-rotate, resize and re-encode. Output has no metadata. */
export async function processPhoto(input) {
  let meta;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    throw new PhotoError(415, 'That file is not an image we can read. Use a JPEG, PNG or WebP photo.');
  }
  if (!ACCEPTED.has(meta.format)) {
    throw new PhotoError(415, 'Use a JPEG, PNG or WebP photo.');
  }
  const encode = (size) => sharp(input, { limitInputPixels: MAX_PIXELS })
    .rotate() // apply the EXIF orientation before the EXIF data is dropped
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: size === SIZES.thumb ? 70 : 80 })
    .toBuffer(); // sharp writes no metadata unless asked to (keepMetadata/withMetadata)
  try {
    const [full, thumb] = await Promise.all([encode(SIZES.full), encode(SIZES.thumb)]);
    return { full, thumb };
  } catch {
    throw new PhotoError(415, 'That image could not be processed. Try another photo.');
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class LocalPhotoStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
  }
  // Ids are UUIDs we generate, checked again here so no request value can
  // ever form a path outside the photo folder.
  #file(userId, photoId, size) {
    if (!UUID.test(userId) || !UUID.test(photoId) || !(size in SIZES)) throw new PhotoError(404, 'Photo not found');
    return path.join(this.dir, userId, `${photoId}-${size}.webp`);
  }
  async put(userId, { full, thumb }) {
    const photoId = randomUUID();
    await fs.mkdir(path.join(this.dir, userId), { recursive: true });
    await Promise.all([
      fs.writeFile(this.#file(userId, photoId, 'full'), full, { flag: 'wx' }),
      fs.writeFile(this.#file(userId, photoId, 'thumb'), thumb, { flag: 'wx' }),
    ]);
    return photoId;
  }
  async read(userId, photoId, size = 'full') {
    try {
      return await fs.readFile(this.#file(userId, photoId, size));
    } catch (e) {
      if (e.code === 'ENOENT') throw new PhotoError(404, 'Photo not found');
      throw e;
    }
  }
  async remove(userId, photoId) {
    await Promise.all(Object.keys(SIZES).map((s) => fs.rm(this.#file(userId, photoId, s), { force: true })));
  }
}

export function createPhotoStore(dir = process.env.PHOTO_DIR ?? path.resolve('data/photos')) {
  return new LocalPhotoStore(dir);
}
