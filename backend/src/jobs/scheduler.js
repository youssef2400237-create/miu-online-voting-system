import cron from 'node-cron';
import { config } from '../config/env.js';
import { pool, withTransaction } from '../config/db.js';
import { logger } from '../utils/logger.js';
import { finalizeEvent } from '../services/eventService.js';
import { finalizeCompetition } from '../services/competitionService.js';
import { purgeExpiredSecurityData } from '../services/otpService.js';

let running = false;

/**
 * Closes everything that has passed its end time and writes the final tallies.
 * Safe to call repeatedly and from several app instances: finalize* lock the row and only act
 * on `published` items, so an item is finalised exactly once.
 *
 * Voting is rejected the moment end_time passes whether or not this job has run, because
 * the vote path derives the state from the database clock (see services/lifecycle.js).
 */
export async function runLifecycleSweep() {
  const [events] = await pool.execute("SELECT id FROM events WHERE status = 'published' AND end_time <= UTC_TIMESTAMP(3)");
  const [competitions] = await pool.execute("SELECT id FROM competitions WHERE status = 'published' AND end_time <= UTC_TIMESTAMP(3)");
  let closed = 0;
  for (const { id } of events) {
    if (await withTransaction((conn) => finalizeEvent(conn, id, { reason: 'scheduled' }))) closed += 1;
  }
  for (const { id } of competitions) {
    if (await withTransaction((conn) => finalizeCompetition(conn, id, { reason: 'scheduled' }))) closed += 1;
  }
  return closed;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const closed = await runLifecycleSweep();
    if (closed) logger.info('Lifecycle sweep closed items', { closed });
    await purgeExpiredSecurityData();
  } catch (err) {
    logger.error('Lifecycle sweep failed', { error: err });
  } finally {
    running = false;
  }
}

export function startScheduler() {
  if (!config.scheduler.enabled) return null;
  if (!cron.validate(config.scheduler.cron)) throw new Error('SCHEDULER_CRON is not a valid cron expression.');
  tick(); // catch up immediately after a restart
  return cron.schedule(config.scheduler.cron, tick, { timezone: 'UTC' });
}
