// AST → HTML。所有文本在这里统一转义；只输出白名单标签。

const ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

function renderNodes(nodes, state) {
  return (nodes || []).map((node) => renderNode(node, state)).join('');
}

function renderList(items, ordered, state) {
  const root = { depth: -1, children: [] };
  const stack = [root];
  for (const item of items) {
    const node = { depth: item.depth, content: item.children, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].depth >= node.depth) {
      stack.pop();
    }
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }

  const renderLevel = (children) => {
    const tag = ordered ? 'ol' : 'ul';
    const body = children
      .map((item) => {
        const nested = item.children.length ? renderLevel(item.children) : '';
        return `<li>${renderNodes(item.content, state)}${nested}</li>`;
      })
      .join('');
    return `<${tag}>${body}</${tag}>`;
  };

  return renderLevel(root.children);
}

function classAttr(className) {
  return className ? ` class="${escapeHtml(className)}"` : '';
}

function renderNode(node, state) {
  if (!node) return '';
  switch (node.type) {
    case 'text':
      return escapeHtml(node.value).replace(/\n/g, '<br>');
    case 'bold':
      return `<strong>${renderNodes(node.children, state)}</strong>`;
    case 'italic':
      return `<em>${renderNodes(node.children, state)}</em>`;
    case 'span':
      return `<span${classAttr(node.className)}>${renderNodes(node.children, state)}</span>`;
    case 'footnote': {
      state.footnotes.push(node);
      const index = state.footnotes.length;
      return `<sup class="footnote-ref"><a href="#fn-${index}" id="fnref-${index}">${index}</a></sup>`;
    }
    case 'wikilink':
      return `<a class="wikilink" data-page="${escapeHtml(node.dataPage)}" href="${escapeHtml(
        node.href
      )}">${renderNodes(node.children, state)}</a>`;
    case 'link':
    case 'url': {
      const href = escapeHtml(node.href);
      const rel = node.external ? ' rel="nofollow noopener"' : '';
      const cls = node.external ? ' class="external"' : '';
      return `<a href="${href}"${cls}${rel}>${renderNodes(node.children, state)}</a>`;
    }
    case 'heading': {
      const level = Math.min(Math.max(node.level, 1), 6);
      return `<h${level}>${renderNodes(node.children, state)}</h${level}>`;
    }
    case 'paragraph':
      return `<p>${renderNodes(node.children, state)}</p>`;
    case 'list':
      return renderList(node.items, node.ordered, state);
    case 'table': {
      const rows = node.rows
        .map((row) => {
          const cells = row.cells
            .map((cell) => {
              const tag = cell.header ? 'th' : 'td';
              const cls = cell.align ? ` class="align-${cell.align}"` : '';
              return `<${tag}${cls}>${renderNodes(cell.children, state)}</${tag}>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      return `<table>${rows}</table>`;
    }
    case 'quote':
      return `<blockquote><p>${renderNodes(node.children, state)}</p></blockquote>`;
    case 'code': {
      const cls = node.lang ? ` class="language-${escapeHtml(node.lang)}"` : '';
      return `<pre><code${cls}>${escapeHtml(node.text)}</code></pre>`;
    }
    case 'div':
      return `<div${classAttr(node.className)}>${renderNodes(node.children, state)}</div>`;
    case 'module':
      return node.html ?? '';
    case 'hr':
      return '<hr>';
    case 'root':
      return renderNodes(node.children, state);
    default:
      return node.children ? renderNodes(node.children, state) : '';
  }
}

function renderFootnotes(state) {
  if (!state.footnotes.length) return '';
  const items = state.footnotes
    .map(
      (node, index) =>
        `<li id="fn-${index + 1}">${renderNodes(node.children, state)} <a class="footnote-back" href="#fnref-${
          index + 1
        }">↩</a></li>`
    )
    .join('');
  return `<section class="footnotes"><h2>脚注</h2><ol>${items}</ol></section>`;
}

export function render(ast, options = {}) {
  const state = { footnotes: [], modules: options.modules ?? {} };
  const body = renderNodes(ast?.children, state);
  return body + renderFootnotes(state);
}
