import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getCookie, setCookie } from 'hono/cookie';

const TOKEN_COOKIE = 'csrf';
const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const TOKEN_RE = /^[a-f0-9]{64}$/;
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// 双提交 CSRF：Cookie 里放随机 token，表单/请求头再带一份，服务端比对。
// 不落库，多实例与 serverless 下都成立；不需要在会话表加列。
export function ensureCsrfToken(c) {
  let token = getCookie(c, TOKEN_COOKIE);
  if (!token || !TOKEN_RE.test(token)) {
    token = randomBytes(32).toString('hex');
    setCookie(c, TOKEN_COOKIE, token, {
      httpOnly: true,
      secure: COOKIE_SECURE,
      sameSite: 'Lax',
      path: '/',
      maxAge: TOKEN_TTL_SECONDS,
    });
  }
  c.set('csrfToken', token);
  return token;
}

export function isUnsafeMethod(method) {
  return UNSAFE_METHODS.has(String(method || '').toUpperCase());
}

function sameHost(c, value) {
  try {
    return new URL(value).host === c.req.header('host');
  } catch {
    return false;
  }
}

async function submittedToken(c) {
  const headerToken = c.req.header('x-csrf-token');
  if (headerToken) return headerToken;

  const type = c.req.header('content-type') || '';
  try {
    if (type.includes('application/json')) {
      const data = await c.req.raw.clone().json();
      return typeof data?._csrf === 'string' ? data._csrf : '';
    }
    if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
      const form = await c.req.raw.clone().formData();
      const value = form.get('_csrf');
      return typeof value === 'string' ? value : '';
    }
  } catch {
    return '';
  }
  return '';
}

export async function verifyCsrf(c) {
  // 1) 来源校验：浏览器发起的跨站写请求一律拒绝。
  //    没有 Origin/Referer 的请求（curl、服务间调用）不构成 CSRF，交给 token 兜底。
  const origin = c.req.header('origin');
  const referer = c.req.header('referer');
  if (origin && !sameHost(c, origin)) return false;
  if (!origin && referer && !sameHost(c, referer)) return false;

  // 2) token 校验：Cookie 与表单隐藏字段（或请求头）必须一致。
  const cookieToken = getCookie(c, TOKEN_COOKIE);
  if (!cookieToken || !TOKEN_RE.test(cookieToken)) return false;

  const token = await submittedToken(c);
  if (!TOKEN_RE.test(token) || token.length !== cookieToken.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(cookieToken));
}
