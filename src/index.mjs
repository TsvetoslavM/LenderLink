import 'dotenv/config';
import { loadConfig } from './config.mjs';
import { createPool } from './db.mjs';
import { createLogger } from './logger.mjs';
import { createServer } from './server.mjs';

const config = loadConfig();
const log = createLogger(config.logLevel);
const pool = createPool(config.databaseUrl);

const server = await createServer({ config, pool, log });

try {
  await server.start();
  log.info({ msg: 'server_started', port: config.port });
} catch (err) {
  log.error({ msg: 'server_start_failed', err: err.message });
  process.exit(1);
}

const shutdown = async (signal) => {
  log.info({ msg: 'shutdown', signal });
  await server.stop({ timeout: 10_000 });
  await pool.end();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
