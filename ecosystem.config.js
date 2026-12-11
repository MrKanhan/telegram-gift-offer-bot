// pm2 process file: `pm2 start ecosystem.config.js && pm2 save`
// Worker mode: one always-on process serves the dashboard and runs the engines.
module.exports = {
  apps: [
    {
      name: 'gift-offer-desk',
      script: 'src/server.js',
      env: { NODE_ENV: 'production', RUN_MODE: 'worker' },
      max_memory_restart: '700M',
      restart_delay: 5000,
      kill_timeout: 10000,
    },
  ],
};
