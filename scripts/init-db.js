process.env.ADMIN_EMAIL = 'britishce44@gmail.com';
process.env.ADMIN_PASSWORD = 'Majed@123456789@www';
require('dotenv').config();
const { initDatabase, queries } = require('../db');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
(async () => {
  await initDatabase();
  const email = process.env.ADMIN_EMAIL || 'britishce44@gmail.com';
  const pw = process.env.ADMIN_PASSWORD || 'Majed@123456789@www';
  const existing = queries.getUserByEmail.get(email);
  if (!existing) {
    const hash = await bcrypt.hash(pw, 12);
    queries.createUser.run(uuidv4(), email, hash, 'Administrator', 'admin');
    console.log('Admin user created: ' + email);
  } else {
    console.log('Admin user already exists: ' + email);
  }
  console.log('Database ready');
  process.exit(0);
})().catch(e => { console.error('Error:', e.message); process.exit(1); });
