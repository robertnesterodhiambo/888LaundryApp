// Startup file for cPanel's "Setup Node.js App". The host loads this file with require(),
// which can't load server.js directly, and doesn't read .env, so both are handled here.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const env = join(__dirname, '.env');
if (existsSync(env)) process.loadEnvFile(env);

import('./server.js').then(({ start }) => start()).catch((err) => {
  console.error(err);
  process.exit(1);
});
