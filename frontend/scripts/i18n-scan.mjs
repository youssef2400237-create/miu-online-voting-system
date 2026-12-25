#!/usr/bin/env node
/**
 * i18n coverage scan.
 *   node scripts/i18n-scan.mjs            -> checks, exits 1 on problems
 *   node scripts/i18n-scan.mjs --dump     -> prints every used key with its source files and interpolation params
 *
 * Checks:
 *  1. every static t('key') used in src exists in the English bundle,
 *  2. every dynamic t(`prefix.${x}`) has an explicit expected-children list below and all children exist,
 *  3. English and Arabic bundles have exactly the same keys, and the same {{placeholders}},
 *  4. no locale value is empty.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');

/** Dynamic keys: prefix -> list of the suffixes the code can produce. */
export const DYNAMIC = {
  'states.': ['draft', 'scheduled', 'open', 'closed', 'results_published', 'cancelled', 'published'],
  'roles.': ['student', 'club_manager', 'admin', 'system'],
  'errors.': null, // validated separately against the backend error codes below
  'eventForm.fields.': ['allowDelegatedVoting', 'category', 'clubId', 'coverImagePath', 'description', 'eligibleFacultyId', 'endTime', 'eventType', 'options', 'question', 'resultsPolicy', 'startTime', 'title'],
  'landing.features.': ['secure', 'transparent', 'easy'],
  'landing.steps.': ['register.title', 'register.text', 'clubs.title', 'clubs.text', 'vote.title', 'vote.text', 'results.title', 'results.text'],
  'landing.promises.': ['oneVote.title', 'oneVote.text', 'privacy.title', 'privacy.text', 'fair.title', 'fair.text'],
  'eventManage.done.': ['publish', 'close', 'cancel', 'publish-results', 'withhold-results', 'delete'],
  'admin.competitions.done.': ['publish', 'close', 'cancel', 'publish-results', 'withhold-results', 'delete'],
  'audit.entities.': ['user', 'faculty', 'club', 'event', 'competition', 'settings', 'vote'],
  'audit.actions.': [
    'club.create', 'club.update', 'club.activate', 'club.deactivate', 'club_manager.assign', 'club_manager.update', 'club_manager.revoke',
    'competition.create', 'competition.create_and_publish', 'competition.update', 'competition.publish', 'competition.close', 'competition.close_and_publish_results',
    'competition.cancel', 'competition.delete_draft', 'competition.results_publish', 'competition.results_withhold',
    'event.create', 'event.create_and_publish', 'event.update', 'event.publish', 'event.close', 'event.close_and_publish_results',
    'event.cancel', 'event.delete_draft', 'event.results_publish', 'event.results_withhold',
    'faculty.create', 'faculty.update', 'faculty.delete',
    'settings.delegated_voting_enable', 'settings.delegated_voting_disable',
    'user.create', 'user.update', 'user.activate', 'user.deactivate', 'user.role_change', 'user.remove',
    'vote.delegated'
  ]
};

/** Top-level groups that may appear as plain string literals (e.g. validator return values, nav config). */
const KNOWN_NAMESPACES = ['app', 'common', 'nav', 'theme', 'language', 'states', 'roles', 'footer', 'auth', 'landing', 'scene', 'otp', 'upload', 'countdown', 'pagination', 'charts', 'validation', 'errors', 'dashboard', 'events', 'vote', 'clubs', 'competitions', 'results', 'profile', 'settings', 'manager', 'delegated', 'eventManage', 'eventForm', 'competitionForm', 'admin', 'audit', 'notFound'];

export const ERROR_CODES = [
  'account_disabled', 'admin_cannot_subscribe', 'already_subscribed', 'already_voted', 'bad_request', 'cannot_assign_admin', 'cannot_modify_self',
  'club_conflict', 'club_inactive', 'club_not_found', 'club_subscription_required', 'competition_not_found', 'confirmation_required', 'conflict',
  'csrf_invalid', 'delegated_self_vote', 'delegated_voting_disabled', 'delegated_voting_not_authorized', 'event_closed', 'event_has_votes',
  'event_not_closed', 'event_not_deletable', 'event_not_editable', 'event_not_found', 'event_not_open', 'event_not_started', 'faculty_conflict',
  'faculty_in_use', 'faculty_not_found', 'file_required', 'file_too_large', 'forbidden', 'forbidden_role', 'forbidden_scope', 'internal_error',
  'invalid_credentials', 'invalid_image', 'invalid_json', 'invalid_option', 'invalid_transition', 'invalid_upload', 'last_admin', 'login_rate_limited',
  'manager_event_permission_required', 'manager_not_found', 'manager_role_via_assignment', 'network_error', 'not_eligible', 'not_found',
  'not_subscribed', 'origin_not_allowed', 'otp_attempts_exceeded', 'otp_cooldown', 'otp_expired', 'otp_invalid', 'otp_rate_limited',
  'password_unchanged', 'payload_too_large', 'profile_conflict', 'rate_limited', 'registration_expired', 'registration_unavailable',
  'results_not_available', 'role_cannot_vote', 'route_not_found', 'sms_delivery_failed', 'subscription_limit_reached', 'unauthorized',
  'unsubscribe_locked', 'user_conflict', 'user_inactive', 'user_not_found', 'validation_error', 'voter_not_eligible'
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'locales' || name === 'test') continue;
      walk(p, out);
    } else if (/\.(jsx?|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

function merge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) target[key] = merge(target[key] ?? {}, value);
    else target[key] = value;
  }
  return target;
}

function safeLoad(lang) {
  try {
    return loadBundle(lang);
  } catch {
    return {};
  }
}

function loadBundle(lang) {
  const dir = join(src, 'i18n', 'locales', lang);
  const bundle = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    merge(bundle, JSON.parse(readFileSync(join(dir, f), 'utf8')));
  }
  return flatten(bundle);
}

const placeholders = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

export function scan() {
  const files = walk(src);
  const used = new Map(); // key -> {files:Set, params:Set}
  const dynamic = new Map(); // prefix -> files
  const bundleEn = safeLoad('en');
  const topLevel = new Set([...KNOWN_NAMESPACES, ...Object.keys(bundleEn).map((k) => k.split('.')[0])]);

  const addKey = (key, file, params = []) => {
    const entry = used.get(key) ?? { files: new Set(), params: new Set() };
    entry.files.add(relative(src, file));
    params.forEach((p) => entry.params.add(p));
    used.set(key, entry);
  };

  for (const file of files) {
    const text = readFileSync(file, 'utf8');

    // t('a.b') / t("a.b") with optional options object (params extracted from the same call).
    const callRe = /\bt\(\s*(['"])([A-Za-z0-9_.-]+)\1\s*(?:,\s*(\{[^}]*\}))?/g;
    for (const m of text.matchAll(callRe)) {
      const params = m[3] ? [...m[3].matchAll(/(\w+)\s*(?::|,|\})/g)].map((x) => x[1]).filter((p) => !['defaultValue', 'count'].includes(p)) : [];
      addKey(m[2], file, params);
    }
    // t(`a.b.${x}`) -> dynamic prefix
    for (const m of text.matchAll(/\bt\(\s*`([A-Za-z0-9_.-]*)\$\{/g)) {
      const set = dynamic.get(m[1]) ?? new Set();
      set.add(relative(src, file));
      dynamic.set(m[1], set);
    }
    // plain string literals that look like keys in known namespaces (e.g. nav config arrays: label: 'nav.dashboard')
    for (const m of text.matchAll(/(['"])([a-z][A-Za-z]*(?:\.[A-Za-z0-9_-]+)+)\1/g)) {
      const key = m[2];
      if (topLevel.has(key.split('.')[0]) && !used.has(key) && !/\.(jsx?|css|json|svg|png|jpe?g|webp|ico)$/.test(key)) addKey(key, file);
    }
  }
  return { used, dynamic, bundleEn };
}

export function check() {
  const problems = [];
  const { used, dynamic, bundleEn } = scan();
  const bundleAr = loadBundle('ar');

  const has = (bundle, key) => Object.prototype.hasOwnProperty.call(bundle, key);
  const hasPrefix = (bundle, prefix) => Object.keys(bundle).some((k) => k.startsWith(prefix));

  for (const [key, { files }] of used) {
    if (!has(bundleEn, key) && !hasPrefix(bundleEn, `${key}.`)) problems.push(`missing in en: ${key}  (${[...files].join(', ')})`);
  }
  for (const [prefix, files] of dynamic) {
    if (!(prefix in DYNAMIC)) problems.push(`dynamic key prefix "${prefix}" has no expected-children list in scripts/i18n-scan.mjs (${[...files].join(', ')})`);
  }
  for (const [prefix, children] of Object.entries(DYNAMIC)) {
    const list = prefix === 'errors.' ? ERROR_CODES : children;
    for (const c of list) {
      if (!has(bundleEn, prefix + c)) problems.push(`missing in en: ${prefix}${c} (dynamic)`);
    }
  }
  const enKeys = new Set(Object.keys(bundleEn));
  const arKeys = new Set(Object.keys(bundleAr));
  for (const k of enKeys) if (!arKeys.has(k)) problems.push(`missing in ar: ${k}`);
  for (const k of arKeys) if (!enKeys.has(k)) problems.push(`extra in ar (not in en): ${k}`);
  for (const k of enKeys) {
    if (arKeys.has(k) && placeholders(bundleEn[k]) !== placeholders(bundleAr[k])) {
      problems.push(`placeholder mismatch: ${k}  en={${placeholders(bundleEn[k])}} ar={${placeholders(bundleAr[k])}}`);
    }
  }
  for (const [lang, b] of [['en', bundleEn], ['ar', bundleAr]]) {
    for (const [k, v] of Object.entries(b)) if (typeof v !== 'string' || !v.trim()) problems.push(`empty value in ${lang}: ${k}`);
  }
  // Keys present in the bundle but never referenced (informational only).
  const unused = [...enKeys].filter((k) => !used.has(k) && ![...Object.keys(DYNAMIC)].some((p) => k.startsWith(p)) && ![...used.keys()].some((u) => k.startsWith(`${u}.`)));
  return { problems, unused, usedCount: used.size, enCount: enKeys.size, arCount: arKeys.size };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--dump')) {
    const { used, dynamic } = (() => {
      // dump works even when no locale files exist yet
      try {
        return scan();
      } catch {
        return { used: new Map(), dynamic: new Map() };
      }
    })();
    const keys = [...used.keys()].sort();
    for (const k of keys) {
      const e = used.get(k);
      console.log(`${k}\t${[...e.files].join(',')}\t${[...e.params].join(',')}`);
    }
    for (const [p, f] of dynamic) console.log(`DYNAMIC\t${p}\t${[...f].join(',')}`);
  } else {
    const { problems, unused, usedCount, enCount, arCount } = check();
    console.log(`keys used in code: ${usedCount} | en keys: ${enCount} | ar keys: ${arCount}`);
    if (unused.length) console.log(`(info) ${unused.length} bundle keys are not referenced statically (may be dynamic): ${unused.slice(0, 12).join(', ')}${unused.length > 12 ? ', …' : ''}`);
    if (problems.length) {
      console.error(`\n${problems.length} problem(s):`);
      problems.forEach((p) => console.error(' - ' + p));
      process.exit(1);
    }
    console.log('i18n OK');
  }
}
