import { config } from '../config/env.js';

const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const threshold = config.isTest && config.logLevel === 'info' ? levels.silent : levels[config.logLevel];

// Keys that must never reach a log line, whatever the caller passes in.
const SENSITIVE = /pass(word)?|secret|token|otp|code|authorization|cookie|hash/i;

function redact(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SENSITIVE.test(k) ? '[redacted]' : redact(v, depth + 1)])
    );
  }
  return value;
}

function write(level, message, meta) {
  if (levels[level] < threshold) return;
  const line = { time: new Date().toISOString(), level, message, ...(meta ? { meta: redact(meta) } : {}) };
  const out = level === 'error' || level === 'warn' ? console.error : console.log;
  out(JSON.stringify(line));
}

export const logger = {
  debug: (m, meta) => write('debug', m, meta),
  info: (m, meta) => write('info', m, meta),
  warn: (m, meta) => write('warn', m, meta),
  error: (m, meta) => write('error', m, meta)
};
