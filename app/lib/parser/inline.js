// 行内解析：[[链接]]、**粗体**、//斜体//、[[span]]、[[footnote]]、裸 URL
// 注意：文本不做 HTML 转义，转义统一在 render.js 完成

const PASSTHROUGH = new Set([
  'html',
  'code',
  'module',
  'include',
  'image',
  'file',
  'iframe',
  'div',
  'span',
  'toc',
  'footnote',
  'math',
]);

// 只接受白名单 class，避免把任意属性带进 HTML。
export function parseClass(attrs) {
  if (!attrs) return '';
  const match = /class\s*=\s*["']([^"']*)["']/i.exec(attrs);
  if (!match) return '';
  return match[1]
    .split(/\s+/)
    .filter((name) => /^[A-Za-z0-9_-]+$/.test(name))
    .join(' ');
}

function makeLink(inner, opts) {
  const parts = inner.split('|');
  const target = parts[0].trim();
  const label = parts.slice(1).join('|').trim();
  if (!target) return null;

  if (/^https?:\/\/\S+$/.test(target)) {
    return {
      type: 'link',
      href: target,
      external: true,
      children: parseInline(label || target, opts),
    };
  }

  // 未知指令原样输出
  const name = target.split(/\s+/)[0].toLowerCase();
  if (PASSTHROUGH.has(name)) return null;

  // 站内页面链接：只接受 slug 字符。红/蓝状态在读取时由 markWikilinks 判定。
  if (/^[A-Za-z0-9_-]+$/.test(target) && opts.site) {
    const slug = target.toLowerCase();
    return {
      type: 'wikilink',
      dataPage: slug,
      href: `/${opts.site}/${slug}`,
      children: parseInline(label || target, opts),
    };
  }

  return null;
}

export function parseInline(text, opts = {}) {
  const nodes = [];
  let buffer = '';
  let i = 0;

  const flush = () => {
    if (buffer) {
      nodes.push({ type: 'text', value: buffer });
      buffer = '';
    }
  };

  while (i < text.length) {
    const rest = text.slice(i);
    let m;

    if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest))) {
      flush();
      nodes.push({ type: 'bold', children: parseInline(m[1], opts) });
      i += m[0].length;
      continue;
    }

    if ((m = /^\/\/(?=\S)([\s\S]*?\S)\/\//.exec(rest))) {
      flush();
      nodes.push({ type: 'italic', children: parseInline(m[1], opts) });
      i += m[0].length;
      continue;
    }

    if ((m = /^\[\[span(?:\s+([^\]]*))?\]\]([\s\S]*?)\[\[\/span\]\]/.exec(rest))) {
      flush();
      nodes.push({
        type: 'span',
        className: parseClass(m[1]),
        children: parseInline(m[2], opts),
      });
      i += m[0].length;
      continue;
    }

    if ((m = /^\[\[footnote\]\]([\s\S]*?)\[\[\/footnote\]\]/.exec(rest))) {
      flush();
      nodes.push({ type: 'footnote', children: parseInline(m[1], opts) });
      i += m[0].length;
      continue;
    }

    // Wikidot 风格的三括号站内链接：[[[page]]] / [[[page|label]]]
    if ((m = /^\[\[\[([^\]|]+)(?:\|([^\]]*))?\]\]\]/.exec(rest))) {
      const target = m[1].trim();
      const label = (m[2] ?? '').trim();
      if (/^[A-Za-z0-9_-]+$/.test(target) && opts.site) {
        flush();
        const slug = target.toLowerCase();
        nodes.push({
          type: 'wikilink',
          dataPage: slug,
          href: `/${opts.site}/${slug}`,
          children: parseInline(label || target, opts),
        });
        i += m[0].length;
        continue;
      }
    }

    if (rest.startsWith('[[')) {
      const end = rest.indexOf(']]');
      if (end > 2) {
        const link = makeLink(rest.slice(2, end), opts);
        if (link) {
          flush();
          nodes.push(link);
          i += end + 2;
          continue;
        }
      }
    }

    if ((m = /^https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)]/.exec(rest))) {
      flush();
      nodes.push({ type: 'url', href: m[0], children: [{ type: 'text', value: m[0] }] });
      i += m[0].length;
      continue;
    }

    buffer += text[i];
    i += 1;
  }

  flush();
  return nodes;
}
