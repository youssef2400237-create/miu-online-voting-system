import { describe, expect, it } from 'vitest';
import { maskPhone, maskStudentId, normalizePhone } from '../src/utils/phone.js';
import { buildTally, canTransition, VALID_TRANSITIONS } from '../src/services/lifecycle.js';
import { detectImageType } from '../src/services/uploadService.js';
import { generateOtp, generateReceiptCode, hashOtp, safeEqualHex } from '../src/utils/crypto.js';
import { passwordSchema, phoneSchema, usernameSchema } from '../src/validators/common.js';
import { normalizeOutput } from '../src/utils/response.js';

describe('phone helpers', () => {
  it('normalises Egyptian mobile formats', () => {
    for (const input of ['01012345678', '+201012345678', '201012345678', '00201012345678', '010 1234 5678', '٠١٠١٢٣٤٥٦٧٨']) {
      expect(normalizePhone(input)).toBe('+201012345678');
    }
    for (const prefix of ['010', '011', '012', '015']) expect(normalizePhone(`${prefix}12345678`)).toBe(`+20${prefix.slice(1)}12345678`);
  });
  it('rejects invalid numbers and foreign numbers unless allowed', () => {
    for (const bad of ['', '123', '01312345678', '0101234567', '+14155550100', 'abc', null, undefined, 1012345678]) expect(normalizePhone(bad)).toBeNull();
    expect(normalizePhone('+14155550100', { allowInternational: true })).toBe('+14155550100');
  });
  it('masks private values', () => {
    expect(maskPhone('+201012345678')).toBe('+20********78');
    expect(maskStudentId('2023001')).toBe('****001');
  });
});

describe('validation schemas', () => {
  it('enforces the password policy', () => {
    for (const bad of ['short1A', 'alllowercase1', 'ALLUPPERCASE1', 'NoDigitsHere', `${'a'.repeat(40)}A1${'b'.repeat(40)}`]) expect(passwordSchema.safeParse(bad).success).toBe(false);
    expect(passwordSchema.safeParse('GoodPassw0rd').success).toBe(true);
  });
  it('enforces usernames', () => {
    for (const bad of ['ab', '_start', 'has space', 'semi;colon', 'x'.repeat(31)]) expect(usernameSchema.safeParse(bad).success).toBe(false);
    expect(usernameSchema.safeParse('Youssef.m-1_x').success).toBe(true);
  });
  it('transforms phone numbers', () => {
    expect(phoneSchema.parse('01012345678')).toBe('+201012345678');
    expect(phoneSchema.safeParse('nope').success).toBe(false);
  });
});

describe('tally and lifecycle', () => {
  it('computes percentages, ranks and a single winner', () => {
    const t = buildTally([{ id: 1, votes: 6 }, { id: 2, votes: 3 }, { id: 3, votes: 1 }]);
    expect(t.total).toBe(10);
    expect(t.rows.map((r) => r.percentage)).toEqual([60, 30, 10]);
    expect(t.winners).toEqual([1]);
    expect(t.isTie).toBe(false);
  });
  it('shares the win on a tie with standard competition ranking, and has no winner without votes', () => {
    const tie = buildTally([{ id: 1, votes: 2 }, { id: 2, votes: 2 }, { id: 3, votes: 1 }]);
    expect(tie.winners).toEqual([1, 2]);
    expect(tie.isTie).toBe(true);
    expect(tie.rows.map((r) => r.rank)).toEqual([1, 1, 3]);
    const none = buildTally([{ id: 1, votes: 0 }, { id: 2, votes: 0 }]);
    expect(none.winners).toEqual([]);
    expect(none.rows.every((r) => r.percentage === 0)).toBe(true);
  });
  it('documents the allowed state transitions', () => {
    expect(canTransition('draft', 'published')).toBe(true);
    expect(canTransition('published', 'closed')).toBe(true);
    expect(canTransition('closed', 'results_published')).toBe(true);
    expect(canTransition('cancelled', 'published')).toBe(false);
    expect(canTransition('results_published', 'draft')).toBe(false);
    expect(Object.keys(VALID_TRANSITIONS)).toContain('cancelled');
  });
});

describe('uploads and crypto', () => {
  it('detects image types by magic bytes only', () => {
    expect(detectImageType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20)]))?.ext).toBe('jpg');
    expect(detectImageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]))?.ext).toBe('png');
    expect(detectImageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]))?.ext).toBe('webp');
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImageType(Buffer.from('GIF89a' + ' '.repeat(20)))).toBeNull();
    expect(detectImageType(Buffer.alloc(3))).toBeNull();
  });
  it('generates numeric OTPs of the configured length and hashes them per challenge', () => {
    for (let i = 0; i < 50; i += 1) expect(generateOtp()).toMatch(/^\d{6}$/);
    const a = hashOtp('c1', '123456');
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(a).not.toBe(hashOtp('c2', '123456'));
    expect(safeEqualHex(a, hashOtp('c1', '123456'))).toBe(true);
    expect(safeEqualHex(a, hashOtp('c1', '123457'))).toBe(false);
  });
  it('generates opaque receipt codes', () => {
    const codes = new Set(Array.from({ length: 200 }, generateReceiptCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^VOT-[A-HJ-NP-Z2-9]{10}$/);
  });
});

describe('response normalisation', () => {
  it('converts DATETIME strings to ISO UTC and 0/1 flags to booleans', () => {
    const out = normalizeOutput({ createdAt: '2026-10-11 14:30:00.123', isActive: 1, canVote: 0, count: 1, name: 'x' });
    expect(out).toEqual({ createdAt: '2026-10-11T14:30:00.123Z', isActive: true, canVote: false, count: 1, name: 'x' });
  });
});
