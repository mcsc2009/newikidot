import { parseInline, parseClass } from './inline.js';

const CODE_OPEN = /^\[\[code(?:\s+([A-Za-z0-9_+-]+))?\]\]$/;
const CODE_CLOSE = /^\[\[\/code\]\]$/;
const HEADING = /^(\+{1,6})\s+(.+)$/;
const HR = /^-{4,}$/;
const LIST = /^([*#]+)\s+(.+)$/;
const INCLUDE = /^\[\[include\s+([A-Za-z0-9_-]+)(?:\s[^\]]*)?\]\]$/;
const MODULE = /^\[\[(?:module|modle)\s+([A-Za-z0-9_-]+)([^\]]*)\]\]$/i;
const DIV_OPEN = /^\[\[div(?:\s+([^\]]*))?\]\]$/;
const DIV_CLOSE = /^\[\[\/div\]\]$/;

const MAX_INCLUDE_DEPTH = 5;
const MAX_DIV_DEPTH = 10;

function isBlockStart(line) {
  const text = line.trim();
  return (
    CODE_OPEN.test(text) ||
    CODE_CLOSE.test(text) ||
    HEADING.test(text) ||
    HR.test(text) ||
    text.startsWith('||') ||
    text.startsWith('>') ||
    LIST.test(text) ||
    INCLUDE.test(text) ||
    MODULE.test(text) ||
    DIV_OPEN.test(text) ||
    DIV_CLOSE.test(text)
  );
}

function parseTableRow(line, opts) {
  const inner = line
    .trim()
    .replace(/^\|\|/, '')
    .replace(/\|\|\s*$/, '');
  const cells = inner.split('||').map((cell) => {
    let text = cell.trim();
    let header = false;
    let align = '';
    if (text.startsWith('~')) {
      header = true;
      text = text.slice(1).trim();
    } else if (text.startsWith('>')) {
      align = 'right';
      text = text.slice(1).trim();
    } else if (text.startsWith('<')) {
      align = 'left';
      text = text.slice(1).trim();
    } else if (text.startsWith('=')) {
      align = 'center';
      text = text.slice(1).trim();
    }
    return {
      header,
      align,
      children: parseInline(text, opts),
    };
  });
  return { type: 'row', cells };
}

export async function parse(source, opts = {}) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  const includeDepth = opts.includeDepth ?? 0;
  const divDepth = opts.divDepth ?? 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const text = line.trim();

    if (!text) {
      i += 1;
      continue;
    }

    const include = INCLUDE.exec(text);
    if (include) {
      const slug = include[1].toLowerCase();
      const visited = opts.visited ?? new Set();
      let included = null;
      if (
        includeDepth < MAX_INCLUDE_DEPTH &&
        !visited.has(slug) &&
        typeof opts.getPageContent === 'function'
      ) {
        included = await opts.getPageContent(slug);
      }
      if (typeof included === 'string') {
        const ast = await parse(included, {
          ...opts,
          includeDepth: includeDepth + 1,
          visited: new Set([...visited, slug]),
        });
        blocks.push(...ast.children);
      } else {
        // 目标不存在、无权限、超深度或成环：原样输出
        blocks.push({ type: 'paragraph', children: [{ type: 'text', value: text }] });
      }
      i += 1;
      continue;
    }

    const moduleMatch = MODULE.exec(text);
    if (moduleMatch) {
      blocks.push({
        type: 'module',
        name: moduleMatch[1].toLowerCase(),
        args: (moduleMatch[2] ?? '').trim(),
      });
      i += 1;
      continue;
    }

    const divOpen = DIV_OPEN.exec(text);
    if (divOpen && divDepth < MAX_DIV_DEPTH) {
      const body = [];
      let depth = 1;
      i += 1;
      while (i < lines.length) {
        const inner = lines[i].trim();
        if (DIV_OPEN.test(inner)) depth += 1;
        if (DIV_CLOSE.test(inner)) {
          depth -= 1;
          if (depth === 0) break;
        }
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const ast = await parse(body.join('\n'), { ...opts, divDepth: divDepth + 1 });
      blocks.push({
        type: 'div',
        className: parseClass(divOpen[1]),
        children: ast.children,
      });
      continue;
    }

    if (DIV_CLOSE.test(text)) {
      blocks.push({ type: 'paragraph', children: [{ type: 'text', value: text }] });
      i += 1;
      continue;
    }

    const codeOpen = CODE_OPEN.exec(text);
    if (codeOpen) {
      const lang = codeOpen[1] || '';
      const body = [];
      i += 1;
      while (i < lines.length && !CODE_CLOSE.test(lines[i].trim())) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // 吃掉闭合行
      blocks.push({ type: 'code', lang, text: body.join('\n') });
      continue;
    }

    if (CODE_CLOSE.test(text)) {
      // 孤立的闭合标记，当普通文本处理
      blocks.push({ type: 'paragraph', children: [{ type: 'text', value: text }] });
      i += 1;
      continue;
    }

    const heading = HEADING.exec(text);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseInline(heading[2].trim(), opts),
      });
      i += 1;
      continue;
    }

    if (HR.test(text)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (text.startsWith('||')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('||')) {
        rows.push(parseTableRow(lines[i], opts));
        i += 1;
      }
      blocks.push({ type: 'table', rows });
      continue;
    }

    if (text.startsWith('>')) {
      const parts = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        parts.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', children: parseInline(parts.join('\n'), opts) });
      continue;
    }

    const list = LIST.exec(text);
    if (list) {
      const ordered = list[1][0] === '#';
      const items = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i].trim());
        if (!m || (m[1][0] === '#') !== ordered) break;
        items.push({ depth: m[1].length, children: parseInline(m[2].trim(), opts) });
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // 段落：收集到空行或下一个块起始
    const paragraph = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      (paragraph.length === 0 || !isBlockStart(lines[i]))
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n'), opts) });
  }

  return { type: 'root', children: blocks };
}
