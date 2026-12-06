const buckets = new Map();
let requests = 0;

function clientIp(c) {
  const real = c.req.header('x-real-ip');
  if (real) return real.trim();
  const cf = c.req.header('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return c.env?.incoming?.socket?.remoteAddress || 'unknown';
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
