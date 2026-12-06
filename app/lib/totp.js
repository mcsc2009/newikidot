import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉 I O 0 1
const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW = 1;

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateSecret() {
  return base32Encode(randomBytes(20));
}

function codeForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 2 ** 32), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

export function totpAt(secret, time = Date.now()) {
  const step = Math.floor(time / 1000 / STEP_SECONDS);
  return { code: codeForStep(secret, step), step };
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

// 返回通过验证的时间步；lastStep 用于拒绝已用过的码。
export function verifyTotp(secret, code, { lastStep = 0, now = Date.now() } = {}) {
  const clean = String(code ?? '').replace(/\s/g, '');
  if (!new RegExp(`^\\d{${DIGITS}}$`).test(clean)) return null;
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  for (let offset = -WINDOW; offset <= WINDOW; offset += 1) {
    const step = current + offset;
    if (step <= lastStep) continue;
    if (safeEqual(codeForStep(secret, step), clean)) return step;
  }
  return null;
}

export function otpauthUri(username, secret) {
  const issuer = 'newikidot';
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

function randomCode(length) {
  let output = '';
  for (let i = 0; i < length; i += 1) {
    output += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  }
  return output;
}

export function generateSetupCode() {
  return `SETUP${randomCode(10)}`;
}

export function normalizeSetupCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashSetupCode(username, code) {
  return createHash('sha256')
    .update(`setup:${String(username).toLowerCase()}:${normalizeSetupCode(code)}`)
    .digest('hex');
}

export function generateRecoveryCodes(count = 8) {
  return Array.from({ length: count }, () => {
    const raw = randomCode(10);
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

export function normalizeRecoveryCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(username, code) {
  return createHash('sha256')
    .update(`recovery:${String(username).toLowerCase()}:${normalizeRecoveryCode(code)}`)
    .digest('hex');
}

export function isRecoveryCodeFormat(code) {
  return /^[A-Z2-9]{5}-[A-Z2-9]{5}$/i.test(String(code ?? '').trim());
}
