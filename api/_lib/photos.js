// Saving photos uploaded on /admin.
//  - Production: straight into the Cloudflare R2 bucket the game loads photos
//    from, using R2's S3-compatible API. Needs these environment variables
//    (set in Vercel): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
//    and optionally R2_BUCKET (default "guess-cornell-photos").
//  - Local development (`npm start`, no R2 variables): into panos/admin/, which
//    the dev server also serves, so nothing reaches the real bucket.

import { createHash, createHmac } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const r2 = () => {
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: keyId, R2_SECRET_ACCESS_KEY: secret } = process.env;
  return account && keyId && secret
    ? { account, keyId, secret, bucket: process.env.R2_BUCKET || 'guess-cornell-photos' }
    : null;
};

/** Where uploaded photos go: 'r2', 'local', or null when uploads aren't set up. */
export function photoStorage() {
  if (r2()) return 'r2';
  return process.env.VERCEL ? null : 'local';
}

export const LOCAL_DIR = path.join('panos', 'admin');

export async function savePhoto(name, data) {
  const where = photoStorage();
  if (where === 'local') {
    const dir = path.join(process.cwd(), LOCAL_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, name), data);
    return;
  }
  if (!where) throw new Error('Photo uploads are not set up.');
  const { account, keyId, secret, bucket } = r2();
  const host = `${account}.r2.cloudflarestorage.com`;
  const headers = {
    'cache-control': 'public,max-age=31536000,immutable', // names are content hashes
    'content-type': 'image/jpeg',
  };
  const auth = signV4({
    method: 'PUT', host, path: `/${bucket}/${name}`, headers, body: data,
    region: 'auto', keyId, secret, now: new Date(),
  });
  const res = await fetch(`https://${host}/${bucket}/${name}`, {
    method: 'PUT', headers: { ...headers, ...auth }, body: data,
  });
  if (!res.ok) throw new Error(`R2 upload failed (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest();

/**
 * AWS Signature Version 4 for one S3 request (R2 speaks the same protocol).
 * `headers` are the extra headers to sign (lowercase names); returns the
 * headers to add: authorization, x-amz-date and x-amz-content-sha256.
 */
export function signV4({ method, host, path: p, query = '', headers = {}, body = '', payloadHash, region, keyId, secret, now }) {
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, ''); // 20261201T120000Z
  const day = amzDate.slice(0, 8);
  const hash = payloadHash ?? sha256(body);
  const all = { ...headers, host, 'x-amz-content-sha256': hash, 'x-amz-date': amzDate };
  const names = Object.keys(all).sort();
  const canonical = [
    method, p, query,
    names.map((h) => `${h}:${String(all[h]).trim()}\n`).join(''),
    names.join(';'),
    hash,
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': hash,
  };
}

/** Width and height of a JPEG, or null if it isn't one. */
export function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; } // padding
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; } // no length
    // Start-of-frame markers (not DHT C4, JPG C8 or DAC CC) hold the size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
