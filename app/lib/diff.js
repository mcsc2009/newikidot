const MAX_DIFF_LINES = 2000;

// 行级 LCS diff，返回 [{ type: 'same' | 'add' | 'del', text, oldNo, newNo }]。
export function diffLines(oldText, newText) {
  const a = String(oldText ?? '').split('\n');
  const b = String(newText ?? '').split('\n');

  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return { tooLarge: true, rows: [] };
  }

  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const rows = [];
  let i = 0;
  let j = 0;
  let oldNo = 1;
  let newNo = 1;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: 'same', text: a[i], oldNo: oldNo++, newNo: newNo++ });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ type: 'del', text: a[i], oldNo: oldNo++, newNo: null });
      i++;
    } else {
      rows.push({ type: 'add', text: b[j], oldNo: null, newNo: newNo++ });
      j++;
    }
  }
  while (i < n) rows.push({ type: 'del', text: a[i++], oldNo: oldNo++, newNo: null });
  while (j < m) rows.push({ type: 'add', text: b[j++], oldNo: null, newNo: newNo++ });

  return { tooLarge: false, rows };
}
