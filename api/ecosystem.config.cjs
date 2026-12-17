const path = require('node:path');
const os = require('node:os');

const root = path.join(os.homedir(), 'year-tracker-api');

module.exports = {
  apps: [{
    name: 'year-tracker-api',
    cwd: path.join(root, 'current'),
    script: path.join(root, 'current', 'server.mjs'),
    node_args: ['--env-file=' + path.join(os.homedir(), '.config/year-tracker-api/.env')],
    env: { NODE_ENV: 'production' },
    restart_delay: 2000,
    kill_timeout: 5000
  }]
};
