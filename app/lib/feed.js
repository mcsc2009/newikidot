import { escapeHtml } from './parser/render.js';

export function atomDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return new Date().toISOString();
  if (text.includes('T')) return text.endsWith('Z') ? text : `${text}Z`;
  return `${text.replace(' ', 'T')}Z`;
}

export function atomFeed({ title, id, selfUrl, siteUrl, updated, entries }) {
  const items = entries
    .map(
      (entry) => `  <entry>
    <title>${escapeHtml(entry.title)}</title>
    <link href="${escapeHtml(entry.link)}"/>
    <id>${escapeHtml(entry.id)}</id>
    <updated>${escapeHtml(atomDate(entry.updated))}</updated>
    <author><name>${escapeHtml(entry.author || 'newikidot')}</name></author>
    <summary>${escapeHtml(entry.summary || '')}</summary>
  </entry>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">
  <title>${escapeHtml(title)}</title>
  <link href="${escapeHtml(selfUrl)}" rel="self"/>
  <link href="${escapeHtml(siteUrl)}"/>
  <id>${escapeHtml(id)}</id>
  <updated>${escapeHtml(atomDate(updated))}</updated>
  <generator>newikidot</generator>
${items}
</feed>`;
}
