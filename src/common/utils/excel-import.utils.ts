import XLSX from 'xlsx';

export function readSpreadsheetText(value: unknown): string {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .trim();
}

export function normalizeImportText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

export function isBlankSpreadsheetDate(value: unknown): boolean {
  const raw = readSpreadsheetText(value);
  return (
    !raw ||
    (typeof value === 'number' && value === 0) ||
    raw === '0' ||
    raw === '-' ||
    raw === '–' ||
    raw === '—'
  );
}

function makeUtcDate(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

export function parseExcelDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : makeUtcDate(
          value.getUTCFullYear(),
          value.getUTCMonth() + 1,
          value.getUTCDate(),
        );
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (!parsed?.y || !parsed.m || !parsed.d) return null;
    return makeUtcDate(parsed.y, parsed.m, parsed.d);
  }

  const raw = readSpreadsheetText(value);
  const compact = raw.match(/^([0-9]{4})([0-9]{2})([0-9]{2})$/);
  if (compact) {
    return makeUtcDate(
      Number(compact[1]),
      Number(compact[2]),
      Number(compact[3]),
    );
  }
  if (/^[0-9]{5,7}(?:\.[0-9]+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial <= 2958465) {
      const parsed = XLSX.SSF.parse_date_code(serial);
      if (parsed?.y && parsed.m && parsed.d) {
        return makeUtcDate(parsed.y, parsed.m, parsed.d);
      }
    }
  }

  const iso = raw.match(
    /^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})(?:[ T].*)?$/,
  );
  if (iso) return makeUtcDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const separated = raw.match(
    /^([0-9]{1,2})[./-]([0-9]{1,2})[./-]([0-9]{2}|[0-9]{4})(?:[ T].*)?$/,
  );
  if (!separated) return null;
  const first = Number(separated[1]);
  const second = Number(separated[2]);
  const rawYear = Number(separated[3]);
  const year =
    separated[3]!.length === 2
      ? rawYear <= 29
        ? 2000 + rawYear
        : 1900 + rawYear
      : rawYear;
  if (first > 12) return makeUtcDate(year, second, first);
  if (second > 12) return makeUtcDate(year, first, second);
  return makeUtcDate(year, second, first);
}
