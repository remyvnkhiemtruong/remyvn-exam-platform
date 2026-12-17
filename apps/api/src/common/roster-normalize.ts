/**
 * Canonical Vietnamese roster normalization shared across AdminService.bulkUpsertRoster
 * and AuthService.registerTempStudent so /dang-ky lookups always match imported rows.
 */
export function normalizeRosterName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeRosterClass(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .toUpperCase()
    .replace(/^LOP[\s:.-]*/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

export function parseGradeFromClass(cls: string): number | null {
  const m = /^(10|11|12)/.exec(normalizeRosterClass(cls));
  return m ? Number(m[1]) : null;
}
