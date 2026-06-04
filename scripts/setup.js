require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { db, queries } = require('../db');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

async function setup() {
  console.log('=== British First Center Setup ===\n');

  // Ensure directories
  ['data', 'logs', 'uploads'].forEach(dir => {
    const p = path.join(__dirname, '..', dir);
    if (!fs.existsSync(p)) {
      fs.mkdirSync(p, { recursive: true });
      console.log(`Created directory: ${dir}/`);
    }
  });

  // Create admin user if not exists
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@britishfc.com';
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin123456';
  const existing = queries.getUserByEmail.get(adminEmail);
  if (!existing) {
    const hash = await bcrypt.hash(adminPassword, 12);
    queries.createUser.run(uuidv4(), adminEmail, hash, 'Administrator', 'admin');
    console.log(`Admin user created: ${adminEmail}`);
  } else {
    console.log(`Admin user already exists: ${adminEmail}`);
  }

  // Verify database
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  console.log(`\nDatabase tables (${tables.length}):`);
  tables.forEach(t => console.log(`  - ${t.name}`));

  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
  console.log(`\nTotal users: ${userCount.count}`);

  console.log('\n=== Setup complete ===');
  console.log(`Run: npm start`);
  console.log(`Login: ${adminEmail} / ${adminPassword}`);
}

setup().catch(err => {
  console.error('Setup failed:', err);
  process.exit(1);
});
