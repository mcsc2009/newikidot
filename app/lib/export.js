import { all } from './db.js';
import { canReadPage } from './permission.js';

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

async function collectExport(site, viewerRole) {
  const pages = await all(
    `SELECT p.id, p.slug, p.title, p.content, p.read_role, p.updated_at,
            p.rating_sum, p.rating_count, u.username AS updated_by
       FROM pages p
       LEFT JOIN users u ON u.id = p.updated_by
      WHERE p.site_id = ? AND p.deleted_at IS NULL
      ORDER BY p.slug`,
    [site.id]
  );

  const tagRows = await all(
    'SELECT page_id, tag FROM page_tags WHERE site_id = ? ORDER BY tag',
    [site.id]
  );
  const revisionRows = await all(
    `SELECT r.id, r.page_id, r.title, r.content, r.created_at, u.username AS author
       FROM revisions r
       LEFT JOIN users u ON u.id = r.author_id
      WHERE r.site_id = ?
      ORDER BY r.page_id, r.id`,
    [site.id]
  );
  const redirects = await all(
    'SELECT from_slug, to_slug, created_at FROM redirects WHERE site_id = ? ORDER BY from_slug',
    [site.id]
  );

  const tags = groupBy(tagRows, 'page_id');
  const revisions = groupBy(revisionRows, 'page_id');

  const exportedPages = pages.map((page) => {
    if (!canReadPage(viewerRole, page)) {
      return { slug: page.slug, restricted: true };
    }
    return {
      slug: page.slug,
      title: page.title,
      content: page.content,
      read_role: page.read_role,
      updated_at: page.updated_at,
      updated_by: page.updated_by ?? null,
      rating_sum: Number(page.rating_sum ?? 0),
      rating_count: Number(page.rating_count ?? 0),
      tags: (tags.get(page.id) ?? []).map((row) => row.tag),
      revisions: (revisions.get(page.id) ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        content: row.content,
        author: row.author ?? null,
        created_at: row.created_at,
      })),
    };
  });

  return {
    site: {
      slug: site.slug,
      display_name: site.display_name,
      created_at: site.created_at,
      nav_top: site.nav_top ?? '',
      nav_side: site.nav_side ?? '',
      custom_css: site.custom_css ?? '',
      exported_at: new Date().toISOString(),
    },
    pages: exportedPages,
    redirects: redirects.map((row) => ({
      from: row.from_slug,
      to: row.to_slug,
      created_at: row.created_at,
    })),
  };
}

// JSON 导出：逐页写入流，避免一次拼出完整字符串。
export function jsonExportStream(site, viewerRole) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        const data = await collectExport(site, viewerRole);
        const push = (text) => controller.enqueue(encoder.encode(text));

        push(`{"site":${JSON.stringify(data.site)},"pages":[`);
        data.pages.forEach((page, index) => {
          if (index) push(',');
          push(JSON.stringify(page));
        });
        push('],"redirects":');
        push(JSON.stringify(data.redirects));
        push('}');
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

function frontmatter(fields) {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) =>
      typeof value === 'number' || typeof value === 'boolean'
        ? `${key}: ${value}`
        : `${key}: ${JSON.stringify(String(value))}`
    );
  return `---\n${lines.join('\n')}\n---\n\n`;
}

async function markdownFiles(site, viewerRole) {
  const data = await collectExport(site, viewerRole);
  const files = [];
  const restricted = data.pages.filter((page) => page.restricted).length;
  const readable = data.pages.length - restricted;

  const readme = `# ${data.site.display_name}

- 站点 slug：${data.site.slug}
- 导出时间：${data.site.exported_at}
- 可导出页面：${readable}
- 受限页面（仅占位）：${restricted}

受限页面因当前账号没有阅读权限，只保留 slug 占位，不包含标题、正文、标签和修订。
`;
  files.push({ name: 'README.md', data: readme });
  files.push({ name: 'site.json', data: JSON.stringify(data.site, null, 2) });
  files.push({ name: 'redirects.json', data: JSON.stringify(data.redirects, null, 2) });
  if (data.site.nav_top) files.push({ name: 'nav-top.md', data: data.site.nav_top });
  if (data.site.nav_side) files.push({ name: 'nav-side.md', data: data.site.nav_side });
  if (data.site.custom_css) files.push({ name: 'custom.css', data: data.site.custom_css });

  for (const page of data.pages) {
    if (page.restricted) {
      files.push({
        name: `pages/${page.slug}.md`,
        data: frontmatter({ slug: page.slug, restricted: true }),
      });
      continue;
    }
    files.push({
      name: `pages/${page.slug}.md`,
      data:
        frontmatter({
          slug: page.slug,
          title: page.title,
          read_role: page.read_role,
          updated_at: page.updated_at,
          updated_by: page.updated_by,
          rating_sum: page.rating_sum,
          rating_count: page.rating_count,
          tags: page.tags.join(', '),
        }) + page.content,
    });
    for (const revision of page.revisions) {
      files.push({
        name: `revisions/${page.slug}/${revision.id}.md`,
        data:
          frontmatter({
            title: revision.title,
            author: revision.author,
            created_at: revision.created_at,
          }) + revision.content,
      });
    }
  }

  return files;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value) {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function u32(value) {
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]);
}

function concat(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// 无依赖 ZIP（store 模式，不压缩）。
function zipStore(files) {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const body = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    const crc = crc32(body);
    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(dosTime),
      u16(dosDate),
      u32(crc),
      u32(body.length),
      u32(body.length),
      u16(name.length),
      u16(0),
      name,
      body,
    ]);
    localParts.push(local);
    centralParts.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x0800),
        u16(0),
        u16(dosTime),
        u16(dosDate),
        u32(crc),
        u32(body.length),
        u32(body.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ])
    );
    offset += local.length;
  }

  const local = concat(localParts);
  const central = concat(centralParts);
  return concat([
    local,
    central,
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(central.length),
    u32(local.length),
    u16(0),
  ]);
}

export async function markdownExportZip(site, viewerRole) {
  return zipStore(await markdownFiles(site, viewerRole));
}
