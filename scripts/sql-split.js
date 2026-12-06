// 比 sql.split(';') 更安全：忽略字符串、标识符和注释里的分号，
// 并让 CREATE TRIGGER ... BEGIN ... END; 作为一条完整语句保留。
export function splitSqlStatements(source) {
  const statements = [];
  let buffer = '';
  let quote = null;
  let lineComment = false;
  let blockComment = false;

  const push = () => {
    const trimmed = buffer.trim();
    if (trimmed) statements.push(trimmed);
    buffer = '';
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (lineComment) {
      if (ch === '\n') {
        lineComment = false;
        buffer += ch;
      }
      continue;
    }

    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }

    if (quote) {
      buffer += ch;
      if (ch === quote) {
        if (next === quote) {
          buffer += next;
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      lineComment = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      buffer += ch;
      continue;
    }

    if (ch === ';') {
      const isTrigger = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(buffer.trimStart());
      // 触发器体内 END; 之前的分号都属于触发器。
      const triggerEnd = /(?:^|\n)\s*END\s*$/i.test(buffer);
      if (isTrigger && !triggerEnd) {
        buffer += ch;
        continue;
      }
      push();
      continue;
    }

    buffer += ch;
  }

  push();
  return statements;
}
