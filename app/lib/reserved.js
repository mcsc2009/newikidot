export const RESERVED = new Set([
  'login',
  'register',
  'logout',
  'api',
  'admin',
  'assets',
  'public',
  'static',
  '_new',
  'search',
  'settings',
  'new',
  'forgot',
  'reset',
  'email-login',
  'mail',
]);

const SITE_SLUG_RE = /^[a-z0-9-]{3,32}$/;
const PAGE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function validateSiteSlug(slug) {
  if (!SITE_SLUG_RE.test(slug)) {
    return '站点 slug 需为 3-32 位小写字母、数字或连字符';
  }
  if (slug.startsWith('-') || slug.endsWith('-')) {
    return '站点 slug 不能以连字符开头或结尾';
  }
  if (RESERVED.has(slug)) {
    return '该 slug 是保留字，请换一个';
  }
  return null;
}

export function validatePageSlug(slug) {
  if (!PAGE_SLUG_RE.test(slug)) {
    return '页面 slug 需为小写字母、数字、连字符或下划线，且不超过 64 位';
  }
  return null;
}
