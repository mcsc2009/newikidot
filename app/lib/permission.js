import { one } from './db.js';

export async function findSite(slug) {
  return one("SELECT * FROM sites WHERE slug = ? AND status = 'active'", [slug]);
}

// 站点角色：owner / admin / editor，非成员返回 null。
export async function getRole(user, site) {
  if (!user || !site) return null;
  if (user.id === site.owner_id) return 'owner';
  const row = await one('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', [
    site.id,
    user.id,
  ]);
  return row?.role ?? null;
}

export function canEditRole(role) {
  return role === 'owner' || role === 'admin' || role === 'editor';
}

export function canManageRole(role) {
  return role === 'owner' || role === 'admin';
}

// 页面锁定后只有站长和管理员可以编辑。
export function canEditPage(role, page) {
  if (!canEditRole(role)) return false;
  if (page?.locked) return canManageRole(role);
  return true;
}

// 公开编辑站（public_edit）允许任何已登录用户以编辑者身份读写，无需加入。
export function effectiveRole(user, site, role) {
  if (role) return role;
  return user && site?.join_mode === 'public_edit' ? 'editor' : null;
}

// 页面读取权限：public 所有人，member 站点成员，editor 仅可编辑者。
export function canReadPage(role, page) {
  if (!page) return false;
  if (page.read_role === 'editor') return canEditRole(role);
  if (page.read_role === 'member') return role !== null;
  return true;
}
