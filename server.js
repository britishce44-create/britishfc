require('dotenv').config();
const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const { v4: uuidv4 } = require('uuid');
const winston = require('winston');
const { db, queries, initDatabase, saveDb, all, run, get } = require('./db');

// ===== Logger =====
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: path.join(__dirname, 'logs', 'error.log'), level: 'error', maxsize: 5242880, maxFiles: 5 }),
    new winston.transports.File({ filename: path.join(__dirname, 'logs', 'combined.log'), maxsize: 5242880, maxFiles: 10 }),
    new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), winston.format.simple()) })
  ]
});

// ===== Environment Config =====
const CONFIG = {
  PORT: parseInt(process.env.PORT) || 3000,
  NODE_ENV: process.env.NODE_ENV || 'development',
  JWT_SECRET: process.env.JWT_SECRET || uuidv4() + uuidv4(),
  JWT_EXPIRY: process.env.JWT_EXPIRY || '24h',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
  BASE_URL: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,
  SSL_KEY: process.env.SSL_KEY || '',
  SSL_CERT: process.env.SSL_CERT || '',
  MAX_ROOM_DURATION: parseInt(process.env.MAX_ROOM_DURATION) || 86400000,
  CLEANUP_INTERVAL: parseInt(process.env.CLEANUP_INTERVAL) || 300000,
  RATE_LIMIT_WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW) || 60000,
  RATE_LIMIT_MAX: parseInt(process.env.RATE_LIMIT_MAX) || 100,
  TURN_SERVER_URL: process.env.TURN_SERVER_URL || 'turn:relay1.expressturn.com:3478',
  TURN_USERNAME: process.env.TURN_USERNAME || 'efZMWJP3T6HSTU98C4',
  TURN_CREDENTIAL: process.env.TURN_CREDENTIAL || 'g7xi45TMwRc7YYre'
};

// ===== SSL / HTTPS =====
let sslOptions = null;
if (CONFIG.SSL_KEY && CONFIG.SSL_CERT && fs.existsSync(CONFIG.SSL_KEY) && fs.existsSync(CONFIG.SSL_CERT)) {
  sslOptions = {
    key: fs.readFileSync(CONFIG.SSL_KEY),
    cert: fs.readFileSync(CONFIG.SSL_CERT)
  };
  logger.info('SSL certificates loaded');
}

// ===== Express App =====
const app = express();
app.use(compression());
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }
}));
app.use(cors({
  origin: CONFIG.NODE_ENV === 'production' ? CONFIG.BASE_URL : '*',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ===== Rate Limiting =====
const apiLimiter = rateLimit({
  windowMs: CONFIG.RATE_LIMIT_WINDOW,
  max: CONFIG.RATE_LIMIT_MAX,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', apiLimiter);

const authLimiter = rateLimit({
  windowMs: 900000,
  max: 10,
  message: { error: 'Too many login attempts, please try again later.' }
});

// ===== Static Files =====
app.use(express.static(path.join(__dirname), {
  maxAge: CONFIG.NODE_ENV === 'production' ? '1d' : 0,
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

// ===== Passport Google OAuth (optional) =====
if (CONFIG.GOOGLE_CLIENT_ID && CONFIG.GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: CONFIG.GOOGLE_CLIENT_ID,
    clientSecret: CONFIG.GOOGLE_CLIENT_SECRET,
    callbackURL: `${CONFIG.BASE_URL}/api/auth/google/callback`
  }, async (accessToken, refreshToken, profile, done) => {
    try {
      let user = queries.getUserByGoogleId(profile.id);
      if (!user) {
        const userId = uuidv4();
        queries.createGoogleUser.run(userId, profile.emails?.[0]?.value || '', profile.displayName, profile.id);
        user = queries.getUserById.get(userId);
      } else {
        queries.updateLastLogin.run(user.id);
      }
      done(null, user);
    } catch (err) {
      done(err, null);
    }
  }));
  logger.info('Google OAuth configured');
} else {
  logger.warn('Google OAuth not configured (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)');
}

// ===== JWT Middleware =====
function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  jwt.verify(token, CONFIG.JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
}

function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (token) {
    jwt.verify(token, CONFIG.JWT_SECRET, (err, user) => {
      req.user = err ? null : user;
      next();
    });
  } else {
    req.user = null;
    next();
  }
}

// ===== API Routes =====
app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const { email, password, displayName } = req.body;
    if (!email || !password || !displayName) return res.status(400).json({ error: 'Email, password, and name required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    const existing = queries.getUserByEmail.get(email);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const hash = await bcrypt.hash(password, 12);
    const userId = uuidv4();
    queries.createUser.run(userId, email, hash, displayName, 'user');
    const token = jwt.sign({ id: userId, email, displayName, role: 'user' }, CONFIG.JWT_SECRET, { expiresIn: CONFIG.JWT_EXPIRY });
    logger.info(`User registered: ${email}`);
    res.json({ token, user: { id: userId, email, displayName, role: 'user' } });
  } catch (err) {
    logger.error('Registration error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    const user = queries.getUserByEmail.get(email);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
    queries.updateLastLogin.run(user.id);
    const token = jwt.sign({ id: user.id, email: user.email, displayName: user.display_name, role: user.role }, CONFIG.JWT_SECRET, { expiresIn: CONFIG.JWT_EXPIRY });
    logger.info(`User logged in: ${email}`);
    res.json({ token, user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role } });
  } catch (err) {
    logger.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

if (CONFIG.GOOGLE_CLIENT_ID && CONFIG.GOOGLE_CLIENT_SECRET) {
  app.get('/api/auth/google', passport.authenticate('google', { scope: ['profile', 'email'], session: false }));
  app.get('/api/auth/google/callback', passport.authenticate('google', { session: false, failureRedirect: '/?login=failed' }), (req, res) => {
    const user = req.user;
    const token = jwt.sign({ id: user.id, email: user.email, displayName: user.display_name, role: user.role }, CONFIG.JWT_SECRET, { expiresIn: CONFIG.JWT_EXPIRY });
    res.redirect(`${CONFIG.BASE_URL}/?token=${token}`);
  });
}

app.get('/api/auth/me', authenticateToken, (req, res) => {
  const user = queries.getUserById.get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user });
});

app.put('/api/auth/profile', authenticateToken, (req, res) => {
  const { displayName, avatarUrl } = req.body;
  queries.updateUserProfile.run(displayName || req.user.displayName, avatarUrl || '', req.user.id);
  res.json({ success: true });
});

// ===== Room API =====
app.post('/api/rooms', optionalAuth, (req, res) => {
  try {
    const roomId = uuidv4().slice(0, 8).toUpperCase();
    const hostId = req.user?.id || 'anonymous-' + uuidv4().slice(0, 6);
    const title = req.body.title || 'Meeting';
    queries.createRoom.run(roomId, hostId, title);
    logger.info(`Room created: ${roomId}`);
    res.json({ roomId, hostId, title });
  } catch (err) {
    logger.error('Create room error:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

app.get('/api/rooms/:roomId', (req, res) => {
  const room = queries.getRoom.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json({ room });
});

app.get('/api/rooms/:roomId/participants', (req, res) => {
  const participants = queries.getRoomParticipants.all(req.params.roomId);
  res.json({ participants });
});

app.get('/api/rooms/:roomId/chat', (req, res) => {
  const messages = queries.getRoomChatHistory.all(req.params.roomId);
  res.json({ messages });
});

app.get('/api/rooms/:roomId/files', (req, res) => {
  const files = queries.getRoomFiles.all(req.params.roomId);
  res.json({ files });
});

app.get('/api/user/history', authenticateToken, (req, res) => {
  const history = queries.getUserRoomHistory.all(req.user.id);
  res.json({ history });
});

app.get('/api/rooms/active', (req, res) => {
  const rooms = queries.getActiveRooms.all();
  res.json({ rooms });
});

// ===== Teacher Rooms (Permanent) =====
app.post('/api/rooms/teacher', authenticateToken, (req, res) => {
  try {
    const roomId = uuidv4().slice(0, 8).toUpperCase();
    const title = req.body.title || 'My Room';
    queries.createRoom.run(roomId, req.user.id, title);
    logger.info(`Teacher room created: ${roomId} by ${req.user.email}`);
    res.json({ roomId, title });
  } catch (err) {
    logger.error('Create teacher room error:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

app.get('/api/rooms/teacher', authenticateToken, (req, res) => {
  try {
    const rooms = all('SELECT id, host_id, title, created_at, participant_count FROM rooms WHERE host_id = ? AND ended_at IS NULL ORDER BY created_at DESC LIMIT 20', [req.user.id]);
    res.json({ rooms });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load rooms' });
  }
});

// ===== Client Config =====
app.get('/api/config', (req, res) => {
  // Use the actual origin the request came from (supports tunnels/hosts)
  const origin = req.headers.origin || req.headers.host || CONFIG.BASE_URL;
  const protocol = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const dynamicUrl = origin.startsWith('http') ? origin : `${protocol}://${origin}`;
  res.json({
    baseUrl: dynamicUrl,
    configuredBaseUrl: CONFIG.BASE_URL,
    host: req.headers.host
  });
});

// ===== Health Check =====
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: Date.now(),
    version: '2.0.0',
    connections: activeConnections,
    activeRooms: rooms.size
  });
});

// ===== Whiteboard WebSocket Server =====
const wss = new (require('ws').Server)({ noServer: true });
const whiteboards = new Map();

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const roomId = url.searchParams.get('room');
  if (!roomId) { ws.close(); return; }

  if (!whiteboards.has(roomId)) whiteboards.set(roomId, []);
  const clients = whiteboards.get(roomId);
  clients.push(ws);

  // Send existing strokes to newly connected client
  const existingStrokes = whiteboards.get(roomId + '_strokes') || [];
  ws.send(JSON.stringify({ type: 'init', strokes: existingStrokes }));

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.type === 'stroke') {
        const strokes = whiteboards.get(roomId + '_strokes') || [];
        strokes.push(msg.stroke);
        if (strokes.length > 10000) strokes.splice(0, strokes.length - 5000);
        whiteboards.set(roomId + '_strokes', strokes);
      } else if (msg.type === 'full') {
        whiteboards.set(roomId + '_strokes', msg.strokes || []);
      }
      // Broadcast to all other clients in same room
      clients.forEach(c => {
        if (c !== ws && c.readyState === 1) c.send(data.toString());
      });
    } catch (e) {}
  });

  ws.on('close', () => {
    const idx = clients.indexOf(ws);
    if (idx > -1) clients.splice(idx, 1);
    if (clients.length === 0) {
      setTimeout(() => {
        if (whiteboards.get(roomId)?.length === 0) {
          whiteboards.delete(roomId);
          whiteboards.delete(roomId + '_strokes');
        }
      }, 300000);
    }
  });
});

// ===== Create HTTP/S Server =====
const server = sslOptions
  ? https.createServer(sslOptions, app)
  : http.createServer(app);

// Upgrade HTTP → WebSocket for whiteboard
server.on('upgrade', (request, socket, head) => {
  if (request.url.startsWith('/whiteboard')) {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

// ===== Socket.IO =====
const io = new Server(server, {
  cors: {
    origin: CONFIG.NODE_ENV === 'production' ? CONFIG.BASE_URL : '*',
    credentials: true,
    methods: ['GET', 'POST']
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
  pingInterval: 25000,
  transports: ['websocket', 'polling']
});

// ===== STUN / TURN =====
const STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
  { urls: 'stun:stun.1und1.de:3478' }
];

function getIceServers() {
  return [
    ...STUN_SERVERS,
    {
      urls: CONFIG.TURN_SERVER_URL,
      username: CONFIG.TURN_USERNAME,
      credential: CONFIG.TURN_CREDENTIAL
    }
  ];
}

// ===== In-Memory Room State =====
const rooms = new Map();
const socketUsers = new Map();
let activeConnections = 0;

// ===== SFU Forwarder Ready =====
class SFUForwarder {
  constructor() {
    this.transport = null;
    this.initialized = false;
  }
  async init() { this.initialized = true; logger.info('SFU forwarder ready'); }
  async relayAudio(senderId, data) { return data; }
  async relayVideo(senderId, data) { return data; }
  getStats() { return { mode: 'mesh', sfuReady: true }; }
}
const sfu = new SFUForwarder();
sfu.init();

// ===== Socket.IO Event Handlers =====
io.on('connection', async (socket) => {
  activeConnections++;
  logger.info(`[connect] ${socket.id} | Active: ${activeConnections}`);

  // Auth during handshake
  let userData = { id: socket.id, userName: 'Guest', role: 'participant' };
  try {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (token) {
      const decoded = jwt.verify(token, CONFIG.JWT_SECRET);
      userData = { id: decoded.id, userName: decoded.displayName || decoded.email, role: decoded.role || 'participant', email: decoded.email };
    }
  } catch (e) { /* continue as guest */ }

  socket.userData = userData;

  // --- Room Management ---
  socket.on('create-room', async (data, callback) => {
    try {
      const roomId = uuidv4().slice(0, 8).toUpperCase();
      const title = data?.title || 'Meeting';
      const hostId = userData.id;

      queries.createRoom.run(roomId, hostId, title);
      queries.addParticipant.run(uuidv4(), roomId, hostId);

      const room = {
        id: roomId, title,
        participants: new Map(),
        hostId: socket.id,
        hostUserId: hostId,
        createdAt: Date.now(),
        locked: false,
        recording: false,
        lobbyEnabled: false,
        lobbyQueue: new Map() // socketId -> { userName, userId, joinedAt }
      };
      room.participants.set(socket.id, {
        id: socket.id, userId: hostId, userName: userData.userName,
        role: 'host', audioMuted: false, videoMuted: false, joinedAt: Date.now()
      });
      rooms.set(roomId, room);
      socketUsers.set(socket.id, { roomId, userId: hostId, userName: userData.userName });
      socket.join(roomId);

      logger.info(`Room created: ${roomId} by ${userData.userName}`);
      callback({
        success: true, roomId, title,
        iceServers: getIceServers(),
        isHost: true,
        user: { id: socket.id, userId: hostId, userName: userData.userName, role: 'host' }
      });
    } catch (err) {
      logger.error('Create room error:', err);
      callback({ success: false, error: err.message });
    }
  });

  socket.on('join-room', async (data, callback) => {
    try {
      const { roomId } = data;
      if (!roomId || !rooms.has(roomId)) {
        return callback({ success: false, error: 'Room not found or expired' });
      }
      const room = rooms.get(roomId);
      if (room.locked) return callback({ success: false, error: 'Room is locked' });

      const participantId = userData.id;
      const isHost = room.hostId === socket.id;
      const isAlreadyInRoom = room.participants.has(socket.id);

      // ===== LOBBY CHECK =====
      // If lobby is enabled and the joiner is not the host and not already in the room,
      // put them in the waiting queue
      if (room.lobbyEnabled && !isHost && !isAlreadyInRoom) {
        // Add to lobby queue (not to participants)
        const lobbyEntry = {
          socketId: socket.id,
          userId: participantId,
          userName: userData.userName,
          joinedAt: Date.now(),
          socket: socket
        };
        room.lobbyQueue.set(socket.id, lobbyEntry);

        // Persist to DB
        queries.addLobbyParticipant.run(uuidv4(), roomId, socket.id, participantId, userData.userName);

        // Join the socket room so they can receive future events
        socket.join(roomId);
        socketUsers.set(socket.id, { roomId, userId: participantId, userName: userData.userName });

        // Notify host
        const hostSocket = io.sockets.sockets.get(room.hostId);
        if (hostSocket) {
          hostSocket.emit('lobby-update', {
            queue: Array.from(room.lobbyQueue.values()).map(e => ({
              socketId: e.socketId, userName: e.userName, userId: e.userId, joinedAt: e.joinedAt
            })),
            count: room.lobbyQueue.size
          });
          hostSocket.emit('lobby-participant-joined', {
            socketId: socket.id, userName: userData.userName
          });
        }

        logger.info(`${userData.userName} entered lobby for room ${roomId}`);
        return callback({
          success: true,
          inLobby: true,
          roomId,
          message: 'Waiting for host to admit you...'
        });
      }
      // ===== END LOBBY CHECK =====

      queries.addParticipant.run(uuidv4(), roomId, participantId);
      socketUsers.set(socket.id, { roomId, userId: participantId, userName: userData.userName });
      socket.join(roomId);

      const existingParticipants = [];
      room.participants.forEach((p, id) => {
        if (id !== socket.id) {
          existingParticipants.push({
            id, userId: p.userId, userName: p.userName,
            audioMuted: p.audioMuted, videoMuted: p.videoMuted, role: p.role
          });
        }
      });

      room.participants.set(socket.id, {
        id: socket.id, userId: participantId, userName: userData.userName,
        role: 'participant', audioMuted: false, videoMuted: false, joinedAt: Date.now()
      });

      queries.updateRoomParticipants.run(room.participants.size, roomId);

      socket.to(roomId).emit('user-joined', {
        id: socket.id, userId: participantId,
        userName: userData.userName,
        participantsCount: room.participants.size
      });
      logger.info(`${userData.userName} joined room ${roomId}`);

      callback({
        success: true, roomId,
        participants: existingParticipants,
        iceServers: getIceServers(),
        isHost: isHost,
        user: { id: socket.id, userId: participantId, userName: userData.userName, role: isHost ? 'host' : 'participant' }
      });
    } catch (err) {
      logger.error('Join room error:', err);
      callback({ success: false, error: err.message });
    }
  });

  // --- WebRTC Signaling ---
  socket.on('offer', (data) => {
    const { target, sdp } = data;
    io.to(target).emit('offer', { sender: socket.id, sdp, senderInfo: socket.userData });
  });

  socket.on('answer', (data) => {
    const { target, sdp } = data;
    io.to(target).emit('answer', { sender: socket.id, sdp });
  });

  socket.on('ice-candidate', (data) => {
    const { target, candidate } = data;
    io.to(target).emit('ice-candidate', { sender: socket.id, candidate });
  });

  // --- Media State ---
  socket.on('mute-audio', (data) => {
    const { muted } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room) {
      const p = room.participants.get(socket.id);
      if (p) p.audioMuted = muted;
      queries.updateParticipantMedia.run(muted ? 1 : 0, p?.videoMuted ? 1 : 0, su.roomId, su.userId);
      socket.to(su.roomId).emit('user-muted-audio', { id: socket.id, muted });
    }
  });

  socket.on('mute-video', (data) => {
    const { muted } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room) {
      const p = room.participants.get(socket.id);
      if (p) p.videoMuted = muted;
      queries.updateParticipantMedia.run(p?.audioMuted ? 1 : 0, muted ? 1 : 0, su.roomId, su.userId);
      socket.to(su.roomId).emit('user-muted-video', { id: socket.id, muted });
    }
  });

  // --- Chat (persisted) ---
  socket.on('chat-message', (data) => {
    const { message, messageType } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room) {
      const p = room.participants.get(socket.id);
      const msgId = uuidv4();
      const msgData = {
        id: msgId,
        sender: socket.id,
        senderId: su.userId,
        senderName: p ? p.userName : 'Unknown',
        message,
        messageType: messageType || 'text',
        timestamp: Date.now()
      };

      // Persist to DB
      try {
        queries.saveChatMessage.run(msgId, su.roomId, su.userId, msgData.senderName, message, messageType || 'text');
      } catch (dbErr) { logger.error('Chat persist error:', dbErr); }

      io.to(su.roomId).emit('chat-message', msgData);
    }
  });

  // --- Screen Share ---
  socket.on('screen-share-started', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    socket.to(su.roomId).emit('screen-share-started', { id: socket.id });
  });

  socket.on('screen-share-stopped', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    socket.to(su.roomId).emit('screen-share-stopped', { id: socket.id });
  });

  // --- Hand Raise ---
  socket.on('raise-hand', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room) {
      const p = room.participants.get(socket.id);
      io.to(su.roomId).emit('hand-raised', { id: socket.id, userName: p ? p.userName : 'Unknown' });
    }
  });

  socket.on('lower-hand', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    socket.to(su.roomId).emit('hand-lowered', { id: socket.id });
  });

  // --- Host Controls ---
  socket.on('lock-room', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      room.locked = true;
      queries.updateRoomLock.run(1, su.roomId);
      io.to(su.roomId).emit('room-locked');
    }
  });

  socket.on('unlock-room', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      room.locked = false;
      queries.updateRoomLock.run(0, su.roomId);
      io.to(su.roomId).emit('room-unlocked');
    }
  });

  socket.on('remove-participant', (data) => {
    const { targetId } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      io.to(targetId).emit('removed-from-room');
      const targetSocket = io.sockets.sockets.get(targetId);
      if (targetSocket) {
        queries.removeParticipant.run(su.roomId, socketUsers.get(targetId)?.userId || '');
        targetSocket.leave(su.roomId);
        room.participants.delete(targetId);
        socketUsers.delete(targetId);
      }
      socket.to(su.roomId).emit('user-left', { id: targetId, participantsCount: room.participants.size });
    }
  });

  socket.on('mute-participant', (data) => {
    const { targetId } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      io.to(targetId).emit('forced-mute');
    }
  });

  socket.on('set-roles', (data) => {
    const { targetId, role } = data;
    io.to(targetId).emit('role-changed', { role });
  });

  // --- File Share ---
  socket.on('file-share', (data) => {
    const { fileName, fileSize, fileType, fileUrl } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room) {
      const fileId = uuidv4();
      try {
        queries.saveSharedFile.run(fileId, su.roomId, su.userId, fileName, fileSize, fileType, fileUrl);
      } catch (dbErr) { logger.error('File share persist error:', dbErr); }
      io.to(su.roomId).emit('file-shared', {
        id: fileId, sender: socket.id, senderName: socket.userData.userName,
        fileName, fileSize, fileType, fileUrl, timestamp: Date.now()
      });
    }
  });

  // --- Recording ---
  socket.on('start-recording', (data) => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      room.recording = true;
      const recId = uuidv4();
      queries.createRecording.run(recId, su.roomId, su.userId);
      io.to(su.roomId).emit('recording-started', { id: recId });
    }
  });

  socket.on('stop-recording', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (room && room.hostId === socket.id) {
      room.recording = false;
      io.to(su.roomId).emit('recording-stopped');
    }
  });

  // ===== LOBBY / WAITING ROOM =====
  socket.on('enable-lobby', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    room.lobbyEnabled = true;
    queries.setLobbyEnabled.run(1, su.roomId);
    io.to(su.roomId).emit('lobby-enabled');
    logger.info(`Lobby enabled in room ${su.roomId}`);
  });

  socket.on('disable-lobby', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    room.lobbyEnabled = false;
    queries.setLobbyEnabled.run(0, su.roomId);
    queries.clearLobbyForRoom.run(su.roomId);

    // Auto-admit anyone still waiting
    const waiting = Array.from(room.lobbyQueue.values());
    room.lobbyQueue.clear();
    waiting.forEach(entry => admitFromLobby(socket.id, entry.socketId));

    io.to(su.roomId).emit('lobby-disabled');
    logger.info(`Lobby disabled in room ${su.roomId}, admitted ${waiting.length} waiting`);
  });

  socket.on('admit-from-lobby', (data) => {
    const { targetId } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    admitFromLobby(socket.id, targetId);
  });

  socket.on('deny-from-lobby', (data) => {
    const { targetId } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    denyFromLobby(socket.id, targetId);
  });

  socket.on('admit-all-from-lobby', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    const waiting = Array.from(room.lobbyQueue.values());
    waiting.forEach(entry => admitFromLobby(socket.id, entry.socketId));
  });

  function admitFromLobby(hostSocketId, targetSocketId) {
    const su = socketUsers.get(hostSocketId);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room) return;
    const entry = room.lobbyQueue.get(targetSocketId);
    if (!entry) return;
    room.lobbyQueue.delete(targetSocketId);

    // Mark in DB
    queries.admitLobbyParticipant.run(targetSocketId);
    queries.addParticipant.run(uuidv4(), su.roomId, entry.userId);

    const targetSocket = io.sockets.sockets.get(targetSocketId);
    if (targetSocket) {
      // Now add to participants
      room.participants.set(targetSocketId, {
        id: targetSocketId, userId: entry.userId, userName: entry.userName,
        role: 'participant', audioMuted: false, videoMuted: false, joinedAt: Date.now()
      });
      queries.updateRoomParticipants.run(room.participants.size, su.roomId);

      // Gather existing participants for the admitted user
      const existingParticipants = [];
      room.participants.forEach((p, id) => {
        if (id !== targetSocketId) {
          existingParticipants.push({
            id, userId: p.userId, userName: p.userName,
            audioMuted: p.audioMuted, videoMuted: p.videoMuted, role: p.role
          });
        }
      });

      // Send admit event to the target
      targetSocket.emit('admitted-to-room', {
        success: true, roomId: su.roomId,
        participants: existingParticipants,
        iceServers: getIceServers(),
        user: { id: targetSocketId, userId: entry.userId, userName: entry.userName, role: 'participant' }
      });

      // Notify everyone that user joined
      io.to(su.roomId).emit('user-joined', {
        id: targetSocketId, userId: entry.userId,
        userName: entry.userName,
        participantsCount: room.participants.size
      });

      logger.info(`${entry.userName} admitted from lobby in room ${su.roomId}`);
    }

    // Update host lobby queue
    const hostSocket = io.sockets.sockets.get(hostSocketId);
    if (hostSocket) {
      hostSocket.emit('lobby-update', {
        queue: Array.from(room.lobbyQueue.values()).map(e => ({
          socketId: e.socketId, userName: e.userName, userId: e.userId, joinedAt: e.joinedAt
        })),
        count: room.lobbyQueue.size
      });
    }
  }

  function denyFromLobby(hostSocketId, targetSocketId) {
    const su = socketUsers.get(hostSocketId);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room) return;
    const entry = room.lobbyQueue.get(targetSocketId);
    if (!entry) return;
    room.lobbyQueue.delete(targetSocketId);

    queries.denyLobbyParticipant.run(targetSocketId);

    const targetSocket = io.sockets.sockets.get(targetSocketId);
    if (targetSocket) {
      targetSocket.emit('denied-from-room');
      targetSocket.leave(su.roomId);
      socketUsers.delete(targetSocketId);
    }

    // Update host lobby queue
    const hostSocket = io.sockets.sockets.get(hostSocketId);
    if (hostSocket) {
      hostSocket.emit('lobby-update', {
        queue: Array.from(room.lobbyQueue.values()).map(e => ({
          socketId: e.socketId, userName: e.userName, userId: e.userId, joinedAt: e.joinedAt
        })),
        count: room.lobbyQueue.size
      });
    }

    logger.info(`${entry.userName} denied from lobby in room ${su.roomId}`);
  }

  // ===== BREAKOUT ROOMS =====
  // In-memory breakout state
  const breakoutSessions = new Map(); // roomId -> { active:bool, groups:[], assignments:Map<socketId, groupIndex>, timer:null }

  function getBreakoutState(roomId) {
    if (!breakoutSessions.has(roomId)) breakoutSessions.set(roomId, { active: false, groups: [], assignments: new Map(), timer: null, startedAt: null });
    return breakoutSessions.get(roomId);
  }

  socket.on('create-breakouts', (data) => {
    const { groupCount } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;

    const numGroups = Math.max(1, Math.min(50, parseInt(groupCount) || 2));
    const bs = getBreakoutState(su.roomId);
    bs.active = true;
    bs.groups = [];
    bs.assignments = new Map();
    bs.startedAt = Date.now();

    for (let i = 0; i < numGroups; i++) {
      const gId = uuidv4().slice(0, 4).toUpperCase();
      bs.groups.push({ id: gId, title: `Group ${i + 1}`, index: i });
      queries.createBreakout.run(uuidv4(), su.roomId, `Group ${i + 1}`);
    }
    queries.clearBreakoutParticipants.run(su.roomId);

    logger.info(`Breakout rooms created: ${numGroups} groups in room ${su.roomId}`);
    io.to(su.roomId).emit('breakouts-created', {
      groups: bs.groups,
      active: true,
      createdBy: socket.id
    });
  });

  socket.on('auto-assign-breakouts', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active || bs.groups.length === 0) return;

    // Collect all participants except host, shuffle, assign evenly
    const participants = [];
    room.participants.forEach((p, sid) => {
      if (sid !== socket.id) participants.push({ id: sid, userName: p.userName, userId: p.userId });
    });

    // Shuffle
    for (let i = participants.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [participants[i], participants[j]] = [participants[j], participants[i]];
    }

    const numGroups = bs.groups.length;
    bs.assignments.clear();
    participants.forEach((p, idx) => {
      const groupIdx = idx % numGroups;
      bs.assignments.set(p.id, groupIdx);
      queries.addBreakoutParticipant.run(uuidv4(), bs.groups[groupIdx].id, p.userId, su.roomId);
    });

    // Host assigned to all groups (can move between them)
    bs.assignments.set(socket.id, -1); // -1 = host (all access)

    io.to(su.roomId).emit('breakouts-assigned', {
      assignments: Array.from(bs.assignments.entries()).map(([sid, gIdx]) => ({
        socketId: sid,
        groupIndex: gIdx,
        groupId: gIdx >= 0 ? bs.groups[gIdx]?.id : 'host'
      }))
    });
    logger.info(`Auto-assigned ${participants.length} participants to ${numGroups} breakout groups`);
  });

  socket.on('join-breakout', (data) => {
    const { groupIndex } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active || groupIndex < 0 || groupIndex >= bs.groups.length) return;

    const prevGroup = bs.assignments.get(socket.id);
    bs.assignments.set(socket.id, groupIndex);

    // Notify peers in previous group to disconnect from this socket
    room.participants.forEach((p, sid) => {
      const pg = bs.assignments.get(sid);
      if (sid !== socket.id && pg === prevGroup) {
        io.to(sid).emit('peer-breakout-change', { peerId: socket.id, leave: true });
      }
    });

    // Notify peers in new group to connect with this socket
    room.participants.forEach((p, sid) => {
      const pg = bs.assignments.get(sid);
      if (sid !== socket.id && pg === groupIndex) {
        io.to(sid).emit('peer-breakout-change', { peerId: socket.id, leave: false, userName: room.participants.get(socket.id)?.userName });
        io.to(socket.id).emit('peer-breakout-change', { peerId: sid, leave: false, userName: p.userName });
      }
    });

    socket.emit('breakout-joined', { groupIndex, groupId: bs.groups[groupIndex].id, title: bs.groups[groupIndex].title });
    logger.info(`${su.userName} joined breakout group ${groupIndex + 1}`);
  });

  socket.on('leave-breakout', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active) return;

    const prevGroup = bs.assignments.get(socket.id);
    bs.assignments.delete(socket.id);

    // Notify peers in previous group to disconnect
    const room = rooms.get(su.roomId);
    if (room) {
      room.participants.forEach((p, sid) => {
        const pg = bs.assignments.get(sid);
        if (sid !== socket.id && pg === prevGroup) {
          io.to(sid).emit('peer-breakout-change', { peerId: socket.id, leave: true });
        }
      });
    }

    socket.emit('breakout-left');
    logger.info(`${su.userName} left breakout`);
  });

  socket.on('move-to-breakout', (data) => {
    const { targetId, groupIndex } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active) return;

    // Force move a participant
    io.to(targetId).emit('forced-breakout-move', { groupIndex });
  });

  socket.on('end-breakouts', () => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active) return;

    bs.active = false;
    bs.assignments.clear();
    if (bs.timer) { clearInterval(bs.timer); bs.timer = null; }
    queries.endBreakouts.run(su.roomId);
    queries.clearBreakoutParticipants.run(su.roomId);

    io.to(su.roomId).emit('breakouts-ended');
    logger.info(`Breakout rooms ended in room ${su.roomId}`);
  });

  socket.on('set-breakout-timer', (data) => {
    const { minutes } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active) return;

    if (bs.timer) { clearInterval(bs.timer); bs.timer = null; }
    let remaining = Math.max(1, parseInt(minutes) || 5) * 60;

    io.to(su.roomId).emit('breakout-timer', { remaining, running: true });

    bs.timer = setInterval(() => {
      remaining--;
      io.to(su.roomId).emit('breakout-timer', { remaining, running: true });
      if (remaining <= 0) {
        clearInterval(bs.timer);
        bs.timer = null;
        // Auto-end breakouts
        bs.active = false;
        bs.assignments.clear();
        queries.endBreakouts.run(su.roomId);
        queries.clearBreakoutParticipants.run(su.roomId);
        io.to(su.roomId).emit('breakouts-ended');
        io.to(su.roomId).emit('breakout-timer', { remaining: 0, running: false });
      }
    }, 1000);
  });

  socket.on('broadcast-to-breakouts', (data) => {
    const { message } = data;
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const room = rooms.get(su.roomId);
    if (!room || room.hostId !== socket.id) return;
    // Send broadcast to all participants in all breakout rooms
    io.to(su.roomId).emit('breakout-broadcast', { message, senderName: socket.userData.userName });
  });

  socket.on('get-breakout-peers', (_, callback) => {
    const su = socketUsers.get(socket.id);
    if (!su) return;
    const bs = getBreakoutState(su.roomId);
    if (!bs.active) return callback({ peers: [] });

    const myGroup = bs.assignments.get(socket.id);
    if (myGroup === undefined || myGroup === null) return callback({ peers: [] });

    const room = rooms.get(su.roomId);
    if (!room) return callback({ peers: [] });

    const peers = [];
    // Host can see all; participants see only their group
    if (myGroup === -1) {
      room.participants.forEach((p, sid) => {
        if (sid !== socket.id) peers.push({ id: sid, userName: p.userName, groupIndex: bs.assignments.get(sid) });
      });
    } else {
      room.participants.forEach((p, sid) => {
        const pg = bs.assignments.get(sid);
        if (sid !== socket.id && pg === myGroup) peers.push({ id: sid, userName: p.userName, groupIndex: myGroup });
      });
    }
    callback({ peers, myGroupIndex: myGroup, active: true });
  });

  // --- SFU Stats ---
  socket.on('sfu-stats', (_, callback) => {
    if (callback) callback(sfu.getStats());
  });

  // --- Disconnect ---
  socket.on('disconnect', () => {
    activeConnections--;
    const su = socketUsers.get(socket.id);
    if (su) {
      // Clean up lobby if user was waiting
      const roomLobby = rooms.get(su.roomId);
      if (roomLobby && roomLobby.lobbyQueue) {
        if (roomLobby.lobbyQueue.has(socket.id)) {
          roomLobby.lobbyQueue.delete(socket.id);
          queries.removeLobbyParticipant.run(socket.id);
          // Notify host
          const hostSocket = io.sockets.sockets.get(roomLobby.hostId);
          if (hostSocket) {
            hostSocket.emit('lobby-update', {
              queue: Array.from(roomLobby.lobbyQueue.values()).map(e => ({
                socketId: e.socketId, userName: e.userName, userId: e.userId, joinedAt: e.joinedAt
              })),
              count: roomLobby.lobbyQueue.size
            });
          }
          socketUsers.delete(socket.id);
          logger.info(`[disconnect] ${socket.id} left lobby | Active: ${activeConnections}`);
          return; // User was only in lobby, skip participant cleanup
        }
      }

      // Clean up breakout assignment
      const bs = breakoutSessions.get(su.roomId);
      if (bs && bs.active) {
        const prevGroup = bs.assignments.get(socket.id);
        bs.assignments.delete(socket.id);
        // Notify group peers
        const roomNotify = rooms.get(su.roomId);
        if (roomNotify) {
          roomNotify.participants.forEach((p, sid) => {
            const pg = bs.assignments.get(sid);
            if (sid !== socket.id && pg === prevGroup) {
              io.to(sid).emit('peer-breakout-change', { peerId: socket.id, leave: true });
            }
          });
        }
      }

      const room = rooms.get(su.roomId);
      if (room) {
        const p = room.participants.get(socket.id);
        room.participants.delete(socket.id);
        queries.removeParticipant.run(su.roomId, su.userId);
        queries.updateRoomParticipants.run(room.participants.size, su.roomId);

        socket.to(su.roomId).emit('user-left', {
          id: socket.id,
          userName: p?.userName || 'Unknown',
          participantsCount: room.participants.size
        });

        if (room.participants.size === 0) {
          setTimeout(() => {
            if (rooms.has(su.roomId) && rooms.get(su.roomId).participants.size === 0) {
              queries.updateRoomEnd.run(su.roomId);
              rooms.delete(su.roomId);
              logger.info(`Room ${su.roomId} cleaned up`);
            }
          }, CONFIG.CLEANUP_INTERVAL);
        } else if (room.hostId === socket.id) {
          const nextHost = room.participants.keys().next().value;
          if (nextHost) {
            room.hostId = nextHost;
            const nextHostData = room.participants.get(nextHost);
            io.to(su.roomId).emit('host-changed', { hostId: nextHost, userName: nextHostData?.userName || 'Host' });
            io.to(nextHost).emit('role-changed', { role: 'host' });
            // Notify new host about lobby queue
            if (room.lobbyEnabled && room.lobbyQueue.size > 0) {
              io.to(nextHost).emit('lobby-update', {
                queue: Array.from(room.lobbyQueue.values()).map(e => ({
                  socketId: e.socketId, userName: e.userName, userId: e.userId, joinedAt: e.joinedAt
                })),
                count: room.lobbyQueue.size
              });
            }
          }
        }
      }
      socketUsers.delete(socket.id);
    }
    logger.info(`[disconnect] ${socket.id} | Active: ${activeConnections}`);
  });
});

// ===== Graceful Shutdown =====
function gracefulShutdown(signal) {
  logger.info(`${signal} received. Shutting down gracefully...`);
  io.close(() => {
    rooms.clear();
    socketUsers.clear();
    saveDb();
    server.close(() => {
      logger.info('Server shut down');
      process.exit(0);
    });
  });
  setTimeout(() => {
    logger.error('Forced shutdown');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// ===== Start Server (async init) =====
async function start() {
  // Initialize database first
  try {
    await initDatabase();
    // DB_PATH is defined inside db.js, not in this scope
  } catch (err) {
    logger.error('Database initialization failed:', err);
    process.exit(1);
  }

  const protocol = sslOptions ? 'HTTPS' : 'HTTP';
  server.listen(CONFIG.PORT, () => {
    logger.info(`========================================`);
    logger.info(`  British First Center Meeting Server`);
    logger.info(`  ${protocol}://localhost:${CONFIG.PORT}`);
    logger.info(`  Environment: ${CONFIG.NODE_ENV}`);
    logger.info(`  SFU Forwarder: ${sfu.initialized ? 'Ready' : 'Not ready'}`);
    logger.info(`  ICE: ${STUN_SERVERS.length} STUN + 1 TURN`);
    logger.info(`========================================`);

    // Auto-create public tunnel via localtunnel
    if (process.env.TUNNEL_ENABLED === 'true') {
      try {
        const lt = require('localtunnel');
        lt({ port: CONFIG.PORT }).then(tunnel => {
          const url = tunnel.url;
          logger.info(`======= PUBLIC ACCESS =======`);
          logger.info(`  🌍 ${url}`);
          logger.info(`  Share this link with students!`);
          logger.info(`=============================`);
          tunnel.on('close', () => logger.warn('Public tunnel closed'));
        }).catch(err => {
          logger.warn(`Tunnel creation failed: ${err.message}`);
        });
      } catch (e) {
        logger.warn(`Tunnel not available (install: npm install localtunnel)`);
      }
    }
  });
}

start();
