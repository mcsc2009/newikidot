const buckets = new Map();
let requests = 0;

// 只有来自可信代理的连接才读取转发头，避免客户端直接伪造。
// 默认信任本机（Nginx / Caddy 同机部署）；'*' 仅用于源站不暴露的托管平台。
const DEFAULT_TRUSTED_PROXY = '127.0.0.1,::1';

function normalizeIp(value) {
  let ip = String(value ?? '').trim();
  if (!ip) return '';
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 0) ip = ip.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function isIPv4(ip) {
  const parts = ip.split('.');
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  );
}

function isIPv6(ip) {
  return ip.includes(':') && /^[0-9a-f:.]+$/i.test(ip) && ip.length <= 45;
}

function isIp(ip) {
  return isIPv4(ip) || isIPv6(ip);
}

function ipv4ToInt(ip) {
  return ip
    .split('.')
    .reduce((total, part) => ((total << 8) + Number(part)) >>> 0, 0);
}

function inIpv4Cidr(ip, cidr) {
  const [network, bitsText] = cidr.split('/');
  if (!isIPv4(ip) || !isIPv4(network)) return false;
  const bits = Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(network) & mask);
}

function trustedProxies() {
  const raw = process.env.TRUSTED_PROXY ?? DEFAULT_TRUSTED_PROXY;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isTrustedProxy(ip) {
  if (!ip) return false;
  return trustedProxies().some((entry) => {
    if (entry === '*') return true;
    if (entry.includes('/')) return inIpv4Cidr(ip, entry);
    return normalizeIp(entry) === ip;
  });
}

function remoteAddress(c) {
  return normalizeIp(
    c.env?.incoming?.socket?.remoteAddress || c.env?.context?.ip || c.env?.ip || ''
  );
}

function forwardedIp(c) {
  const real = normalizeIp(c.req.header('x-real-ip'));
  if (isIp(real)) return real;

  const cf = normalizeIp(c.req.header('cf-connecting-ip'));
  if (isIp(cf)) return cf;

  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map(normalizeIp)
      .filter(isIp);
    // 取最右一跳：可信代理追加的真实来源。
    if (hops.length) return hops[hops.length - 1];
  }
  return '';
}

export function clientIp(c) {
  const remote = remoteAddress(c);
  if (!remote || isTrustedProxy(remote)) {
    const forwarded = forwardedIp(c);
    if (forwarded) return forwarded;
  }
  return remote || 'unknown';
}

function prune(now) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function rateLimit({ name, limit, windowMs }) {
  return async function limiter(c, next) {
    const now = Date.now();
    const key = `${name}:${clientIp(c)}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    requests += 1;
    if (requests % 500 === 0) prune(now);

    if (bucket.count > limit) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return c.json({ ok: false, error: '请求过于频繁，请稍后再试' }, 429);
    }

    await next();
  };
}
