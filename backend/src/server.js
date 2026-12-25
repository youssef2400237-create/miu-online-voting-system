import fs from 'node:fs';
import { config } from './config/env.js';
import { closePool, pingDatabase } from './config/db.js';
import { createApp } from './app.js';
import { startScheduler } from './jobs/scheduler.js';
import { logger } from './utils/logger.js';

async function main() {
  try {
    await pingDatabase();
  } catch (err) {
    logger.error('Cannot connect to MySQL. Start MySQL in the XAMPP Control Panel, import backend/database/schema.sql and check the DB_* values in backend/.env.', { error: err });
    process.exit(1);
  }
  fs.mkdirSync(config.uploads.root, { recursive: true });

  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info(`MIU Voting API listening on http://localhost:${config.port}/api/v1 (${config.env}, SMS provider: ${config.sms.provider})`);
    if (config.sms.provider === 'mock') {
      logger.warn('SMS_PROVIDER=mock: verification codes are printed in this terminal and NOT sent to phones (development only).');
    }
  });
  const task = startScheduler();

  const shutdown = async (signal) => {
    logger.info(`${signal} received, shutting down`);
    task?.stop();
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
