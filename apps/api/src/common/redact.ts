/**
 * Redacts credentials, tokens, and PII from log strings before writing to stdout/stderr.
 */
export function redactLogText(input: string): string {
  if (!input) return input;
  return input
    // Mask credentials inside postgresql:// or redis:// URLs
    .replace(/((?:postgres(?:ql)?|rediss?):\/\/[^:@\s/]+:)[^@\s/]+@/gi, '$1***@')
    // Mask Bearer / Basic authorization tokens
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    // Mask explicit secret/password/token/cookie key=value or JSON fields
    .replace(
      /("?(?:password|passwordHash|refreshToken|accessToken|csrfToken|tokenHash|secret|cookie|exam_session)"?\s*[:=]\s*["']?)[^"'\s,;}\]]+/gi,
      '$1***',
    )
    // Mask email addresses
    .replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '***@***');
}
