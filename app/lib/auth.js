import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { one, run } from './db.js';

const scrypt = promisify(_scrypt);

const KEY_LEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_PREFIX = 'scrypt$v1$';
export const MAX_PASSWORD_LENGTH = 72;
const SESSION_TTL_DAYS = 30;
const COOKIE_NAME = 'sid';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, KEY_LEN, SCRYPT_PARAMS);
  return `${HASH_PREFIX}${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const value = String(stored);
  const body = value.startsWith(HASH_PREFIX) ? value.slice(HASH_PREFIX.length) : value;
  const [salt, hash] = body.split(':');
  if (!salt || !hash) return false;
  const derived = await scrypt(password, salt, KEY_LEN, SCRYPT_PARAMS);
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(derived, expected);
}

export function validateUsername(username) {
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(username)) {
    return '用户名需为 3-32 位字母、数字、下划线或连字符';
  }
  return null;
}

export function validateEmail(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return '邮箱格式不正确';
  }
  return null;
}

export function validatePassword(password) {
  if (
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return `密码长度需为 8-${MAX_PASSWORD_LENGTH} 位`;
  }
  return null;
}

export async function createSession(c, userId) {
  const token = randomBytes(32).toString('hex');
  await run(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES (?, ?, datetime('now', ?))`,
    [sha256(token), userId, `+${SESSION_TTL_DAYS} days`]
  );
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
  });
}

export async function getSessionUser(c) {
  const token = getCookie(c, COOKIE_NAME);
  if (!token) return null;
  return one(
    `SELECT u.id, u.username, u.email, u.is_platform_admin
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
        AND s.expires_at > datetime('now')`,
    [sha256(token)]
  );
}

export async function destroySession(c) {
  const token = getCookie(c, COOKIE_NAME);
  if (token) {
    await run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  }
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}
