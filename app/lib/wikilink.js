// 红蓝链在读取时判定：页面存在为蓝链，不存在为红链并直接指向编辑页。
// 渲染阶段只输出 data-page，状态不写进缓存 HTML。
const WIKILINK_RE = /<a class="wikilink" data-page="([^"]+)" href="[^"]*">/g;

export function markWikilinks(html, slugs, siteSlug) {
  if (!html.includes('data-page="')) return html;
  return html.replace(WIKILINK_RE, (match, page) => {
    if (slugs.has(page)) return match;
    return `<a class="wikilink missing" data-page="${page}" href="/${siteSlug}/${page}/edit">`;
  });
}
