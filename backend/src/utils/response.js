const SQL_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

/**
 * Recursively converts MySQL DATETIME strings (stored as UTC) to ISO-8601 with a 'Z'
 * suffix and converts 0/1 flags whose names start with is, can, has, allow or live to booleans.
 */
export function normalizeOutput(value) {
  if (value == null) return value;
  if (typeof value === 'string') {
    return SQL_DATETIME.test(value) ? `${value.replace(' ', 'T')}${value.includes('.') ? '' : '.000'}Z` : value;
  }
  if (Array.isArray(value)) return value.map(normalizeOutput);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (/^(is|can|has|allow|live)[A-Z_]/.test(key) && (v === 0 || v === 1)) out[key] = v === 1;
      else out[key] = normalizeOutput(v);
    }
    return out;
  }
  return value;
}

export function ok(res, data = null, meta = undefined, status = 200) {
  const body = { success: true, data: normalizeOutput(data) };
  if (meta !== undefined) body.meta = normalizeOutput(meta);
  return res.status(status).json(body);
}

export const created = (res, data, meta) => ok(res, data, meta, 201);

/** Converts a MySQL DATETIME string to a Date (UTC). */
export function sqlToDate(value) {
  if (value instanceof Date) return value;
  return new Date(`${String(value).replace(' ', 'T')}${String(value).includes('.') ? '' : '.000'}Z`);
}

/** snake_case row -> camelCase object (shallow). */
export function camel(row) {
  if (!row) return row;
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v])
  );
}

export const camelAll = (rows) => rows.map(camel);
