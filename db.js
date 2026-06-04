const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'britishfc.db');

let db = null;
let SQL = null;

async function initDatabase() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA foreign_keys = ON');

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      password_hash TEXT,
      display_name TEXT NOT NULL,
      avatar_url TEXT DEFAULT '',
      role TEXT DEFAULT 'user',
      google_id TEXT UNIQUE,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      last_login INTEGER,
      is_verified INTEGER DEFAULT 0,
      settings TEXT DEFAULT '{}'
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      title TEXT DEFAULT 'Meeting',
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      ended_at INTEGER,
      participant_count INTEGER DEFAULT 0,
      max_participants INTEGER DEFAULT 50,
      is_locked INTEGER DEFAULT 0,
      is_recording INTEGER DEFAULT 0,
      metadata TEXT DEFAULT '{}'
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS meeting_participants (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      left_at INTEGER,
      audio_muted INTEGER DEFAULT 0,
      video_muted INTEGER DEFAULT 0,
      is_speaking INTEGER DEFAULT 0,
      role TEXT DEFAULT 'participant'
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      message TEXT NOT NULL,
      message_type TEXT DEFAULT 'text',
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      edited_at INTEGER,
      is_deleted INTEGER DEFAULT 0
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS breakout_rooms (
      id TEXT PRIMARY KEY,
      parent_room_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      is_active INTEGER DEFAULT 1,
      FOREIGN KEY (parent_room_id) REFERENCES rooms(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS breakout_participants (
      id TEXT PRIMARY KEY,
      breakout_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      parent_room_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      left_at INTEGER,
      FOREIGN KEY (breakout_id) REFERENCES breakout_rooms(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS shared_files (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_size INTEGER DEFAULT 0,
      file_type TEXT DEFAULT '',
      file_url TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    )
  `);

  // Create indexes
  try { db.run('CREATE INDEX IF NOT EXISTS idx_rooms_host ON rooms(host_id)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_rooms_created ON rooms(created_at)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_meeting_participants_room ON meeting_participants(room_id)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room_id)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)'); } catch(e){}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_users_google ON users(google_id)'); } catch(e){}

  // Lobby table (Waiting Room)
  db.run(`
    CREATE TABLE IF NOT EXISTS lobby_participants (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      socket_id TEXT NOT NULL,
      user_id TEXT,
      user_name TEXT NOT NULL,
      joined_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      status TEXT DEFAULT 'waiting'
    )
  `);
  try { db.run('CREATE INDEX IF NOT EXISTS idx_lobby_room ON lobby_participants(room_id)'); } catch(e){}
  // Add column if not exists
  try { db.run("ALTER TABLE rooms ADD COLUMN is_lobby_enabled INTEGER DEFAULT 0"); } catch(e){}

  saveDb();
  return db;
}

function saveDb() {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  }
}

// Auto-save periodically
setInterval(saveDb, 10000);

process.on('SIGINT', () => { saveDb(); process.exit(0); });
process.on('SIGTERM', () => { saveDb(); process.exit(0); });

// Statement helpers
function prepare(sql) {
  return db.prepare(sql);
}

function run(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.run(params);
  stmt.free();
  saveDb();
}

function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }
  stmt.free();
  return null;
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

// ===== Queries (compatible with better-sqlite3 API style) =====
// Each query returns an object with .get(), .all(), .run() methods
function qSelect(sql) { return { get: (p) => get(sql, Array.isArray(p) ? p : [p]), all: (p) => all(sql, Array.isArray(p) ? p : [p]) }; }
function qRun(sql) { return { run: (...args) => run(sql, args) }; }

const queries = {
  createUser: { run: (id, email, pw, name, role) => run('INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, ?, ?, ?, ?, strftime(\'%s\',\'now\'))', [id, email, pw, name, role]) },
  createGoogleUser: { run: (id, email, name, googleId) => run('INSERT INTO users (id, email, display_name, google_id, role, is_verified, created_at) VALUES (?, ?, ?, ?, \'user\', 1, strftime(\'%s\',\'now\'))', [id, email, name, googleId]) },
  getUserByEmail: { get: (email) => get('SELECT * FROM users WHERE email = ?', [email]) },
  getUserByGoogleId: { get: (googleId) => get('SELECT * FROM users WHERE google_id = ?', [googleId]) },
  getUserById: { get: (id) => get('SELECT id, email, display_name, avatar_url, role, created_at, last_login, is_verified, settings FROM users WHERE id = ?', [id]) },
  updateLastLogin: { run: (id) => run('UPDATE users SET last_login = strftime(\'%s\',\'now\') WHERE id = ?', [id]) },
  updateUserProfile: { run: (name, avatar, id) => run('UPDATE users SET display_name = ?, avatar_url = ? WHERE id = ?', [name, avatar, id]) },
  createRoom: { run: (id, hostId, title) => run('INSERT INTO rooms (id, host_id, title, created_at) VALUES (?, ?, ?, strftime(\'%s\',\'now\'))', [id, hostId, title]) },
  getRoom: { get: (id) => get('SELECT * FROM rooms WHERE id = ?', [id]) },
  updateRoomEnd: { run: (id) => run('UPDATE rooms SET ended_at = strftime(\'%s\',\'now\') WHERE id = ?', [id]) },
  updateRoomLock: { run: (locked, id) => run('UPDATE rooms SET is_locked = ? WHERE id = ?', [locked, id]) },
  updateRoomParticipants: { run: (count, id) => run('UPDATE rooms SET participant_count = ? WHERE id = ?', [count, id]) },
  getActiveRooms: { all: () => all('SELECT id, host_id, title, created_at, participant_count FROM rooms WHERE ended_at IS NULL ORDER BY created_at DESC LIMIT 50') },
  getUserRoomHistory: { all: (userId) => all('SELECT DISTINCT r.id, r.title, r.created_at, r.ended_at, r.participant_count FROM rooms r INNER JOIN meeting_participants mp ON r.id = mp.room_id WHERE mp.user_id = ? ORDER BY r.created_at DESC LIMIT 20', [userId]) },
  addParticipant: { run: (id, roomId, userId) => run('INSERT OR IGNORE INTO meeting_participants (id, room_id, user_id, joined_at) VALUES (?, ?, ?, strftime(\'%s\',\'now\'))', [id, roomId, userId]) },
  removeParticipant: { run: (roomId, userId) => run('UPDATE meeting_participants SET left_at = strftime(\'%s\',\'now\') WHERE room_id = ? AND user_id = ? AND left_at IS NULL', [roomId, userId]) },
  getRoomParticipants: { all: (roomId) => all('SELECT mp.*, u.display_name, u.avatar_url FROM meeting_participants mp JOIN users u ON mp.user_id = u.id WHERE mp.room_id = ? AND mp.left_at IS NULL', [roomId]) },
  updateParticipantMedia: { run: (audio, video, roomId, userId) => run('UPDATE meeting_participants SET audio_muted = ?, video_muted = ? WHERE room_id = ? AND user_id = ?', [audio, video, roomId, userId]) },
  saveChatMessage: { run: (id, roomId, senderId, senderName, msg, type) => run('INSERT INTO chat_messages (id, room_id, sender_id, sender_name, message, message_type, created_at) VALUES (?, ?, ?, ?, ?, ?, strftime(\'%s\',\'now\'))', [id, roomId, senderId, senderName, msg, type]) },
  getRoomChatHistory: { all: (roomId) => all('SELECT * FROM chat_messages WHERE room_id = ? AND is_deleted = 0 ORDER BY created_at ASC LIMIT 200', [roomId]) },
  createRecording: { run: (id, roomId, startedBy) => run('INSERT INTO recordings (id, room_id, started_by, started_at) VALUES (?, ?, ?, strftime(\'%s\',\'now\'))', [id, roomId, startedBy]) },
  saveSharedFile: { run: (id, roomId, senderId, name, size, type, url) => run('INSERT INTO shared_files (id, room_id, sender_id, file_name, file_size, file_type, file_url) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, roomId, senderId, name, size, type, url]) },
  getRoomFiles: { all: (roomId) => all('SELECT sf.*, u.display_name FROM shared_files sf JOIN users u ON sf.sender_id = u.id WHERE sf.room_id = ? ORDER BY sf.created_at DESC', [roomId]) },
  // Breakout rooms
  createBreakout: { run: (id, parentRoomId, title) => run('INSERT INTO breakout_rooms (id, parent_room_id, title, created_at, is_active) VALUES (?, ?, ?, strftime(\'%s\',\'now\'), 1)', [id, parentRoomId, title]) },
  getBreakoutsByRoom: { all: (parentRoomId) => all('SELECT * FROM breakout_rooms WHERE parent_room_id = ? AND is_active = 1 ORDER BY created_at ASC', [parentRoomId]) },
  endBreakouts: { run: (parentRoomId) => run('UPDATE breakout_rooms SET is_active = 0 WHERE parent_room_id = ?', [parentRoomId]) },
  addBreakoutParticipant: { run: (id, breakoutId, userId, parentRoomId) => run('INSERT INTO breakout_participants (id, breakout_id, user_id, parent_room_id, joined_at) VALUES (?, ?, ?, ?, strftime(\'%s\',\'now\'))', [id, breakoutId, userId, parentRoomId]) },
  removeBreakoutParticipant: { run: (breakoutId, userId) => run('UPDATE breakout_participants SET left_at = strftime(\'%s\',\'now\') WHERE breakout_id = ? AND user_id = ? AND left_at IS NULL', [breakoutId, userId]) },
  getBreakoutParticipants: { all: (breakoutId) => all('SELECT bp.*, u.display_name, u.avatar_url FROM breakout_participants bp JOIN users u ON bp.user_id = u.id WHERE bp.breakout_id = ? AND bp.left_at IS NULL', [breakoutId]) },
  clearBreakoutParticipants: { run: (parentRoomId) => run('UPDATE breakout_participants SET left_at = strftime(\'%s\',\'now\') WHERE parent_room_id = ? AND left_at IS NULL', [parentRoomId]) },
  // Lobby / Waiting Room
  addLobbyParticipant: { run: (id, roomId, socketId, userId, userName) => run('INSERT INTO lobby_participants (id, room_id, socket_id, user_id, user_name) VALUES (?, ?, ?, ?, ?)', [id, roomId, socketId, userId, userName]) },
  removeLobbyParticipant: { run: (socketId) => run('DELETE FROM lobby_participants WHERE socket_id = ?', [socketId]) },
  getLobbyParticipants: { all: (roomId) => all('SELECT * FROM lobby_participants WHERE room_id = ? AND status = \'waiting\' ORDER BY joined_at ASC', [roomId]) },
  clearLobbyForRoom: { run: (roomId) => run('DELETE FROM lobby_participants WHERE room_id = ?', [roomId]) },
  admitLobbyParticipant: { run: (socketId) => run('UPDATE lobby_participants SET status = \'admitted\' WHERE socket_id = ?', [socketId]) },
  denyLobbyParticipant: { run: (socketId) => run('UPDATE lobby_participants SET status = \'denied\' WHERE socket_id = ?', [socketId]) },
  setLobbyEnabled: { run: (enabled, roomId) => run('UPDATE rooms SET is_lobby_enabled = ? WHERE id = ?', [enabled ? 1 : 0, roomId]) },
};

module.exports = { db, queries, initDatabase, saveDb, run, get, all };
