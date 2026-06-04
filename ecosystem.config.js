module.exports = {
  apps: [{
    name: 'britishfc-meeting',
    script: 'server.js',
    instances: process.env.NODE_ENV === 'production' ? 2 : 1,
    exec_mode: 'cluster',
    watch: process.env.NODE_ENV !== 'production',
    max_memory_restart: '1G',
    env: {
      NODE_ENV: 'development',
      PORT: 3000
    },
    env_production: {
      NODE_ENV: 'production',
      PORT: 3000
    },
    error_file: './logs/pm2-error.log',
    out_file: './logs/pm2-out.log',
    log_file: './logs/pm2-combined.log',
    time: true,
    kill_timeout: 10000,
    listen_timeout: 5000,
    shutdown_with_message: true
  }]
};
