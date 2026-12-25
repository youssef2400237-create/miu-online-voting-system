const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC = '۰۱۲۳۴۵۶۷۸۹';

function westernDigits(input) {
  return String(input).replace(/[٠-٩۰-۹]/g, (d) => {
    const a = ARABIC_INDIC.indexOf(d);
    return a >= 0 ? String(a) : String(EASTERN_ARABIC.indexOf(d));
  });
}

/**
 * Normalises a phone number to E.164.
 * Accepts Egyptian mobiles (010/011/012/015 + 8 digits) written as 01012345678,
 * 201012345678, +201012345678 or 00201012345678. When `allowInternational` is true,
 * any other E.164 number (+ followed by 8-15 digits) is accepted too.
 * Returns null when the number is not acceptable.
 */
export function normalizePhone(input, { allowInternational = false } = {}) {
  if (typeof input !== 'string') return null;
  const cleaned = westernDigits(input).trim().replace(/[\s\-().]/g, '');
  const egypt = cleaned.match(/^(?:\+20|0020|20|0)(1[0125]\d{8})$/);
  if (egypt) return `+20${egypt[1]}`;
  if (allowInternational && /^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
  return null;
}

/** +201012345678 -> +20 10******78 (used in API responses and logs). */
export function maskPhone(phone) {
  if (!phone) return '';
  const s = String(phone);
  if (s.length <= 6) return '*'.repeat(s.length);
  return `${s.slice(0, 3)}${'*'.repeat(Math.max(s.length - 5, 2))}${s.slice(-2)}`;
}

/** 2023001 -> ***3001 (students never see other people's IDs; own ID is partially masked). */
export function maskStudentId(id) {
  if (!id) return null;
  const s = String(id);
  if (s.length <= 3) return '*'.repeat(s.length);
  return `${'*'.repeat(s.length - 3)}${s.slice(-3)}`;
}
