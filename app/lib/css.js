export function sanitizeCustomCss(value) {
  return String(value ?? '')
    .replace(/<\s*\/?\s*(script|style)[^>]*>/gi, '')
    .replace(/[<>]/g, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/expression\s*\(/gi, '(')
    .replace(/javascript\s*:/gi, '')
    .slice(0, 20_000);
}
