import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

const app = buildApp();
const close = async () => { await app.close(); await pool.end(); process.exit(0); };
process.on('SIGINT', close);
process.on('SIGTERM', close);

await app.listen({ host: config.host, port: config.port });

