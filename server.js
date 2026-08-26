const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Pool } = require("pg");
const app = express();
const PORT = process.env.PORT || 3000; const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});
const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "clubhouse.json");
const SESSION_TTL = 1000 * 60 * 60 * 24 * 7;

const OWNER_USERNAME = process.env.OWNER_USERNAME || "Scrapofhoy30";
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";

if (!OWNER_PASSWORD) {
  console.warn("WARNING: Set OWNER_PASSWORD in Render Environment Variables before production use.");
}

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

function ensureDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    writeDb({ users: [], games: [], sessions: {} });
  }
  const db = readDb();
  if (!db.users.some(u => u.role === "OWNER" && u.username.toLowerCase() === OWNER_USERNAME.toLowerCase())) {
    if (OWNER_PASSWORD) {
      db.users.push({
        id: crypto.randomUUID(),
        username: OWNER_USERNAME,
        role: "OWNER",
        password: hashPassword(OWNER_PASSWORD),
        createdAt: new Date().toISOString()
      });
      writeDb(db);
    }
  }
}
function readDb() { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
function writeDb(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(check, "hex"));
}
function cleanUser(u) { return { id: u.id, username: u.username, role: u.role }; }

function getToken(req) {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) return header.slice(7);
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/clubhouse_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}
function currentUser(req) {
  const token = getToken(req);
  if (!token) return null;
  const db = readDb();
  const session = db.sessions[token];
  if (!session || session.expiresAt < Date.now()) return null;
  const user = db.users.find(u => u.id === session.userId);
  return user || null;
}
function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "Please log in." });
  req.user = user;
  next();
}
function requireOwner(req, res, next) {
  const user = currentUser(req);
  if (!user || user.role !== "OWNER") return res.status(403).json({ error: "Owner access only." });
  req.user = user;
  next();
}
function safeGame(game) {
  return game;
}
function newGame(input, ownerId) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    code: crypto.randomBytes(4).toString("hex").toUpperCase(),
    type: input.type === "COLLEGE" ? "COLLEGE" : "NFL",
    team1: String(input.team1 || "TEAM 1").trim().slice(0, 40),
    team2: String(input.team2 || "TEAM 2").trim().slice(0, 40),
    price: Number(input.price) >= 0 ? Number(input.price) : 0,
    status: "OPEN",
    numbersDrawn: false,
    numbersTop: [],
    numbersSide: [],
    scores: { q1: [0,0], q2: [0,0], q3: [0,0], final: [0,0] },
    squares: Array.from({length:100}, (_, i) => ({ index:i, playerId:null, playerName:null })),
    createdBy: ownerId,
    createdAt: now,
    updatedAt: now
  };
}

ensureDb();

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  const db = readDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username || "").trim().toLowerCase());
  if (!user || !verifyPassword(String(password || ""), user.password)) {
    return res.status(401).json({ error: "Invalid username or password." });
  }
  const token = crypto.randomBytes(32).toString("hex");
  db.sessions[token] = { userId: user.id, expiresAt: Date.now() + SESSION_TTL };
  writeDb(db);
  res.setHeader("Set-Cookie", `clubhouse_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL/1000}`);
  res.json({ user: cleanUser(user) });
});

app.post("/api/auth/logout", (req, res) => {
  const token = getToken(req);
  if (token) {
    const db = readDb();
    delete db.sessions[token];
    writeDb(db);
  }
  res.setHeader("Set-Cookie", "clubhouse_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax");
  res.json({ ok: true });
});

app.post("/api/auth/register", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (username.length < 3 || username.length > 30 || password.length < 8) {
    return res.status(400).json({ error: "Username must be 3-30 characters and password must be at least 8 characters." });
  }
  const db = readDb();
  if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ error: "Username already exists." });
  }
  const user = {
    id: crypto.randomUUID(), username, role: "PLAYER",
    password: hashPassword(password), createdAt: new Date().toISOString()
  };
  db.users.push(user);
  writeDb(db);
  res.json({ user: cleanUser(user) });
});

app.get("/api/auth/me", requireAuth, (req, res) => res.json({ user: cleanUser(req.user) }));

app.get("/api/games", requireAuth, (req, res) => {
  const db = readDb();
  res.json({ games: db.games.map(safeGame) });
});

app.get("/api/games/:id", requireAuth, (req, res) => {
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id || g.code === req.params.id.toUpperCase());
  if (!game) return res.status(404).json({ error: "Game not found." });
  res.json({ game: safeGame(game) });
});

app.post("/api/games", requireOwner, (req, res) => {
  const db = readDb();
  const game = newGame(req.body || {}, req.user.id);
  db.games.unshift(game);
  writeDb(db);
  res.status(201).json({ game });
});

app.patch("/api/games/:id", requireOwner, (req, res) => {
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id);
  if (!game) return res.status(404).json({ error: "Game not found." });
  const allowed = ["team1","team2","type","price","status"];
  for (const key of allowed) if (req.body[key] !== undefined) {
    if (key === "type") game[key] = req.body[key] === "COLLEGE" ? "COLLEGE" : "NFL";
    else if (key === "price") game[key] = Math.max(0, Number(req.body[key]) || 0);
    else if (key === "status") game[key] = ["OPEN","LOCKED","FINAL"].includes(req.body[key]) ? req.body[key] : game[key];
    else game[key] = String(req.body[key]).trim().slice(0,40);
  }
  game.updatedAt = new Date().toISOString();
  writeDb(db);
  res.json({ game });
});

app.delete("/api/games/:id", requireOwner, (req, res) => {
  const db = readDb();
  const before = db.games.length;
  db.games = db.games.filter(g => g.id !== req.params.id);
  if (db.games.length === before) return res.status(404).json({ error: "Game not found." });
  writeDb(db);
  res.json({ ok: true });
});

app.post("/api/games/:id/claim", requireAuth, (req, res) => {
  if (req.user.role === "OWNER") return res.status(400).json({ error: "Owner accounts cannot claim player squares." });
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id);
  if (!game) return res.status(404).json({ error: "Game not found." });
  if (game.status !== "OPEN") return res.status(409).json({ error: "This game is locked." });
  const index = Number(req.body?.index);
  if (!Number.isInteger(index) || index < 0 || index > 99) return res.status(400).json({ error: "Invalid square." });
  const square = game.squares[index];
  if (square.playerId && square.playerId !== req.user.id) return res.status(409).json({ error: "That square is already taken." });
  if (square.playerId === req.user.id) {
    square.playerId = null; square.playerName = null;
  } else {
    square.playerId = req.user.id; square.playerName = req.user.username;
  }
  game.updatedAt = new Date().toISOString();
  writeDb(db);
  res.json({ game });
});

app.post("/api/games/:id/draw", requireOwner, (req, res) => {
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id);
  if (!game) return res.status(404).json({ error: "Game not found." });
  if (game.numbersDrawn) return res.status(409).json({ error: "Numbers have already been drawn." });
  game.numbersTop = [...Array(10).keys()].sort(() => Math.random() - 0.5);
  game.numbersSide = [...Array(10).keys()].sort(() => Math.random() - 0.5);
  game.numbersDrawn = true;
  game.updatedAt = new Date().toISOString();
  writeDb(db);
  res.json({ game });
});

app.patch("/api/games/:id/scores", requireOwner, (req, res) => {
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id);
  if (!game) return res.status(404).json({ error: "Game not found." });
  const s = req.body?.scores || {};
  for (const q of ["q1","q2","q3","final"]) {
    if (Array.isArray(s[q])) game.scores[q] = [Math.max(0, Number(s[q][0])||0), Math.max(0, Number(s[q][1])||0)];
  }
  game.updatedAt = new Date().toISOString();
  writeDb(db);
  res.json({ game });
});

app.post("/api/games/:id/lock", requireOwner, (req, res) => {
  const db = readDb();
  const game = db.games.find(g => g.id === req.params.id);
  if (!game) return res.status(404).json({ error: "Game not found." });
  game.status = ["OPEN","LOCKED","FINAL"].includes(req.body?.status) ? req.body.status : "LOCKED";
  game.updatedAt = new Date().toISOString();
  writeDb(db);
  res.json({ game });
});

app.get("/api/players", requireOwner, (req, res) => {
  const db = readDb();
  res.json({ players: db.users.filter(u => u.role === "PLAYER").map(cleanUser) });
});

app.use(express.static(__dirname));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.listen(PORT, () => console.log(`Clubhouse Sports 2.0 running on ${PORT}`));
