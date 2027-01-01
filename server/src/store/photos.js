// Completion photos: validate, re-encode, store.
//
// Every upload is decoded and re-encoded as WebP. That does three things:
// it rejects anything that isn't really an image, it strips all metadata
// (phone photos carry the GPS position they were taken at, often someone's
// home), and it caps the size we store and serve.
//
// Storage is behind a small interface (put / read / remove / removeAll). Local disk works
// for development and a single server. S3-compatible storage (Cloudflare R2,
// AWS S3, MinIO) is used when PHOTO_S3_BUCKET is set, and is required where the
// disk doesn't survive restarts, such as Cloudflare Containers.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';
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
  /** Delete everything stored for a user. */
  async removeAll(userId) {
    if (!UUID.test(userId)) throw new PhotoError(404, 'Photo not found');
    await fs.rm(path.join(this.dir, userId), { recursive: true, force: true });
  }
}

// Talks to any S3-compatible API with signed requests (SigV4).
export class S3PhotoStore {
  constructor({ endpoint, bucket, accessKeyId, secretAccessKey, region = 'auto' }) {
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('S3 photo storage needs PHOTO_S3_ENDPOINT, PHOTO_S3_BUCKET, PHOTO_S3_ACCESS_KEY_ID and PHOTO_S3_SECRET_ACCESS_KEY');
    }
    this.base = `${endpoint.replace(/\/+$/, '')}/${encodeURIComponent(bucket)}`;
    this.aws = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region });
  }
  #url(userId, photoId, size) {
    if (!UUID.test(userId) || !UUID.test(photoId) || !(size in SIZES)) throw new PhotoError(404, 'Photo not found');
    return `${this.base}/${userId}/${photoId}-${size}.webp`;
  }
  async #send(url, init, okStatuses = [200]) {
    const res = await this.aws.fetch(url, init);
    if (!okStatuses.includes(res.status)) {
      await res.body?.cancel();
      const err = new Error(`Photo storage ${init.method} returned ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res;
  }
  async put(userId, { full, thumb }) {
    const photoId = randomUUID();
    await Promise.all(Object.entries({ full, thumb }).map(([size, body]) => this.#send(this.#url(userId, photoId, size), {
      method: 'PUT', body, headers: { 'content-type': 'image/webp' },
    })));
    return photoId;
  }
  async read(userId, photoId, size = 'full') {
    try {
      const res = await this.#send(this.#url(userId, photoId, size), { method: 'GET' });
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (e.status === 404) throw new PhotoError(404, 'Photo not found');
      throw e;
    }
  }
  async remove(userId, photoId) {
    await Promise.all(Object.keys(SIZES).map((s) => this.#send(this.#url(userId, photoId, s), { method: 'DELETE' }, [200, 204, 404])));
  }
  /**
   * Delete everything stored for a user. Lists the user's folder instead of
   * trusting the ids in the database, so files left behind by a failed
   * replace go too. The credentials need permission to list the bucket.
   */
  async removeAll(userId) {
    if (!UUID.test(userId)) throw new PhotoError(404, 'Photo not found');
    const prefix = `${userId}/`;
    let after = '';
    for (;;) {
      const query = new URLSearchParams({ 'list-type': '2', prefix, ...(after ? { 'start-after': after } : {}) });
      const xml = await (await this.#send(`${this.base}?${query}`, { method: 'GET' })).text();
      // Our keys are UUIDs plus a suffix, so they never contain XML escapes.
      const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
      if (keys.some((k) => !k.startsWith(prefix))) throw new Error('Photo storage listed files outside the requested folder');
      for (let i = 0; i < keys.length; i += 20) {
        await Promise.all(keys.slice(i, i + 20).map((k) => this.#send(`${this.base}/${k}`, { method: 'DELETE' }, [200, 204, 404])));
      }
      if (!keys.length || !/<IsTruncated>true<\/IsTruncated>/.test(xml)) return;
      after = keys.at(-1);
    }
  }
}

export function createPhotoStore(env = process.env) {
  if (env.PHOTO_S3_BUCKET) {
    return new S3PhotoStore({
      endpoint: env.PHOTO_S3_ENDPOINT,
      bucket: env.PHOTO_S3_BUCKET,
      accessKeyId: env.PHOTO_S3_ACCESS_KEY_ID,
      secretAccessKey: env.PHOTO_S3_SECRET_ACCESS_KEY,
      region: env.PHOTO_S3_REGION,
    });
  }
  return new LocalPhotoStore(env.PHOTO_DIR ?? path.resolve('data/photos'));
}
