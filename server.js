const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const SESSION_TTL = 1000 * 60 * 60 * 24 * 7;

const OWNER_USERNAME = process.env.OWNER_USERNAME || "Scrapofhoy30";
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";

if (!process.env.DATABASE_URL) {
  console.error("ERROR: DATABASE_URL is not set in Render Environment Variables.");
}

if (!OWNER_PASSWORD) {
  console.warn("WARNING: Set OWNER_PASSWORD in Render Environment Variables.");
}

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

/* =========================
   DATABASE SETUP
========================= */

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL,
      password TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      game_data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (OWNER_PASSWORD) {
    const existing = await pool.query(
      `SELECT id FROM users
       WHERE LOWER(username) = LOWER($1)
       LIMIT 1`,
      [OWNER_USERNAME]
    );

    if (existing.rows.length === 0) {
      await pool.query(
        `INSERT INTO users
         (id, username, role, password)
         VALUES ($1, $2, 'OWNER', $3)`,
        [
          crypto.randomUUID(),
          OWNER_USERNAME,
          hashPassword(OWNER_PASSWORD)
        ]
      );

      console.log(`Created owner account: ${OWNER_USERNAME}`);
    }
  }

  console.log("PostgreSQL database ready.");
}

/* =========================
   PASSWORDS
========================= */

function hashPassword(
  password,
  salt = crypto.randomBytes(16).toString("hex")
) {
  const hash = crypto
    .scryptSync(password, salt, 64)
    .toString("hex");

  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(":");

  if (!salt || !hash) return false;

  const check = crypto
    .scryptSync(password, salt, 64)
    .toString("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(hash, "hex"),
      Buffer.from(check, "hex")
    );
  } catch {
    return false;
  }
}

function cleanUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role
  };
}

/* =========================
   AUTH
========================= */

function getToken(req) {
  const header = req.headers.authorization || "";

  if (header.startsWith("Bearer ")) {
    return header.slice(7);
  }

  const cookie = req.headers.cookie || "";

  const match = cookie.match(
    /clubhouse_session=([^;]+)/
  );

  return match
    ? decodeURIComponent(match[1])
    : null;
}

async function currentUser(req) {
  const token = getToken(req);

  if (!token) return null;

  const result = await pool.query(
    `SELECT u.*
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = $1
       AND s.expires_at > $2`,
    [token, Date.now()]
  );

  return result.rows[0] || null;
}

async function requireAuth(req, res, next) {
  try {
    const user = await currentUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Please log in."
      });
    }

    req.user = user;
    next();
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Authentication error."
    });
  }
}

async function requireOwner(req, res, next) {
  try {
    const user = await currentUser(req);

    if (!user || user.role !== "OWNER") {
      return res.status(403).json({
        error: "Owner access only."
      });
    }

    req.user = user;
    next();
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Authentication error."
    });
  }
}

/* =========================
   GAME FUNCTIONS
========================= */

function safeGame(game) {
  return game;
}

function newGame(input, ownerId) {
  const now = new Date().toISOString();

  return {
    id: crypto.randomUUID(),

    code: crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase(),

    type:
      input.type === "COLLEGE"
        ? "COLLEGE"
        : "NFL",

    team1:
      String(input.team1 || "TEAM 1")
        .trim()
        .slice(0, 40),

    team2:
      String(input.team2 || "TEAM 2")
        .trim()
        .slice(0, 40),

    price:
      Number(input.price) >= 0
        ? Number(input.price)
        : 0,

    status: "OPEN",

    numbersDrawn: false,

    numbersTop: [],

    numbersSide: [],

    scores: {
      q1: [0, 0],
      q2: [0, 0],
      q3: [0, 0],
      final: [0, 0]
    },

    squares: Array.from(
      { length: 100 },
      (_, i) => ({
        index: i,
        playerId: null,
        playerName: null
      })
    ),

    createdBy: ownerId,

    createdAt: now,

    updatedAt: now
  };
}

async function getGame(id) {
  const result = await pool.query(
    `SELECT game_data
     FROM games
     WHERE id = $1 OR UPPER(code) = UPPER($1)
     LIMIT 1`,
    [id]
  );

  return result.rows[0]
    ? result.rows[0].game_data
    : null;
}

async function saveGame(game) {
  await pool.query(
    `UPDATE games
     SET game_data = $1,
         updated_at = NOW()
     WHERE id = $2`,
    [JSON.stringify(game), game.id]
  );
}

/* =========================
   LOGIN
========================= */

app.post("/api/auth/login", async (req, res) => {
  try {
    const {
      username,
      password
    } = req.body || {};

    const result = await pool.query(
      `SELECT *
       FROM users
       WHERE LOWER(username) = LOWER($1)
       LIMIT 1`,
      [String(username || "").trim()]
    );

    const user = result.rows[0];

    if (
      !user ||
      !verifyPassword(
        String(password || ""),
        user.password
      )
    ) {
      return res.status(401).json({
        error: "Invalid username or password."
      });
    }

    const token = crypto
      .randomBytes(32)
      .toString("hex");

    await pool.query(
      `INSERT INTO sessions
       (token, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [
        token,
        user.id,
        Date.now() + SESSION_TTL
      ]
    );

    res.setHeader(
      "Set-Cookie",
      `clubhouse_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`
    );

    res.json({
      user: cleanUser(user)
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Login failed."
    });
  }
});

/* =========================
   LOGOUT
========================= */

app.post("/api/auth/logout", async (req, res) => {
  try {
    const token = getToken(req);

    if (token) {
      await pool.query(
        `DELETE FROM sessions
         WHERE token = $1`,
        [token]
      );
    }

    res.setHeader(
      "Set-Cookie",
      "clubhouse_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax"
    );

    res.json({
      ok: true
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Logout failed."
    });
  }
});

/* =========================
   REGISTER
========================= */

app.post("/api/auth/register", async (req, res) => {
  try {
    const username =
      String(req.body?.username || "")
        .trim();

    const password =
      String(req.body?.password || "");

    if (
      username.length < 3 ||
      username.length > 30 ||
      password.length < 8
    ) {
      return res.status(400).json({
        error:
          "Username must be 3-30 characters and password must be at least 8 characters."
      });
    }

    const existing = await pool.query(
      `SELECT id
       FROM users
       WHERE LOWER(username) = LOWER($1)
       LIMIT 1`,
      [username]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        error: "Username already exists."
      });
    }

    const user = {
      id: crypto.randomUUID(),
      username,
      role: "PLAYER",
      password: hashPassword(password)
    };

    await pool.query(
      `INSERT INTO users
       (id, username, role, password)
       VALUES ($1, $2, $3, $4)`,
      [
        user.id,
        user.username,
        user.role,
        user.password
      ]
    );

    res.json({
      user: cleanUser(user)
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Registration failed."
    });
  }
});

/* =========================
   CURRENT USER
========================= */

app.get(
  "/api/auth/me",
  requireAuth,
  (req, res) => {
    res.json({
      user: cleanUser(req.user)
    });
  }
);

/* =========================
   GET ALL GAMES
========================= */

app.get(
  "/api/games",
  requireAuth,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT game_data
         FROM games
         ORDER BY created_at DESC`
      );

      res.json({
        games: result.rows.map(
          row => safeGame(row.game_data)
        )
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not load games."
      });
    }
  }
);

/* =========================
   GET ONE GAME
========================= */

app.get(
  "/api/games/:id",
  requireAuth,
  async (req, res) => {
    try {
      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      res.json({
        game: safeGame(game)
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not load game."
      });
    }
  }
);

/* =========================
   CREATE GAME
========================= */

app.post(
  "/api/games",
  requireOwner,
  async (req, res) => {
    try {
      const game =
        newGame(
          req.body || {},
          req.user.id
        );

      await pool.query(
        `INSERT INTO games
         (id, code, game_data)
         VALUES ($1, $2, $3)`,
        [
          game.id,
          game.code,
          JSON.stringify(game)
        ]
      );

      res.status(201).json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not create game."
      });
    }
  }
);

/* =========================
   UPDATE GAME
========================= */

app.patch(
  "/api/games/:id",
  requireOwner,
  async (req, res) => {
    try {
      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      const allowed = [
        "team1",
        "team2",
        "type",
        "price",
        "status"
      ];

      for (const key of allowed) {
        if (req.body[key] === undefined) {
          continue;
        }

        if (key === "type") {
          game[key] =
            req.body[key] === "COLLEGE"
              ? "COLLEGE"
              : "NFL";
        } else if (key === "price") {
          game[key] =
            Math.max(
              0,
              Number(req.body[key]) || 0
            );
        } else if (key === "status") {
          if (
            ["OPEN", "LOCKED", "FINAL"]
              .includes(req.body[key])
          ) {
            game[key] =
              req.body[key];
          }
        } else {
          game[key] =
            String(req.body[key])
              .trim()
              .slice(0, 40);
        }
      }

      game.updatedAt =
        new Date().toISOString();

      await saveGame(game);

      res.json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not update game."
      });
    }
  }
);

/* =========================
   DELETE GAME
========================= */

app.delete(
  "/api/games/:id",
  requireOwner,
  async (req, res) => {
    try {
      const result = await pool.query(
        `DELETE FROM games
         WHERE id = $1`,
        [req.params.id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      res.json({
        ok: true
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not delete game."
      });
    }
  }
);

/* =========================
   CLAIM SQUARE
========================= */

app.post(
  "/api/games/:id/claim",
  requireAuth,
  async (req, res) => {
    try {
      if (req.user.role === "OWNER") {
        return res.status(400).json({
          error:
            "Owner accounts cannot claim player squares."
        });
      }

      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      if (game.status !== "OPEN") {
        return res.status(409).json({
          error:
            "This game is locked."
        });
      }

      const index =
        Number(req.body?.index);

      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index > 99
      ) {
        return res.status(400).json({
          error: "Invalid square."
        });
      }

      const square =
        game.squares[index];

      if (
        square.playerId &&
        square.playerId !== req.user.id
      ) {
        return res.status(409).json({
          error:
            "That square is already taken."
        });
      }

      if (
        square.playerId ===
        req.user.id
      ) {
        square.playerId = null;
        square.playerName = null;
      } else {
        square.playerId =
          req.user.id;

        square.playerName =
          req.user.username;
      }

      game.updatedAt =
        new Date().toISOString();

      await saveGame(game);

      res.json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not claim square."
      });
    }
  }
);

/* =========================
   DRAW NUMBERS
========================= */

app.post(
  "/api/games/:id/draw",
  requireOwner,
  async (req, res) => {
    try {
      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      if (game.numbersDrawn) {
        return res.status(409).json({
          error:
            "Numbers have already been drawn."
        });
      }

      game.numbersTop =
        [...Array(10).keys()]
          .sort(
            () => Math.random() - 0.5
          );

      game.numbersSide =
        [...Array(10).keys()]
          .sort(
            () => Math.random() - 0.5
          );

      game.numbersDrawn = true;

      game.updatedAt =
        new Date().toISOString();

      await saveGame(game);

      res.json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not draw numbers."
      });
    }
  }
);

/* =========================
   UPDATE SCORES
========================= */

app.patch(
  "/api/games/:id/scores",
  requireOwner,
  async (req, res) => {
    try {
      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      const scores =
        req.body?.scores || {};

      for (
        const q of [
          "q1",
          "q2",
          "q3",
          "final"
        ]
      ) {
        if (Array.isArray(scores[q])) {
          game.scores[q] = [
            Math.max(
              0,
              Number(scores[q][0]) || 0
            ),
            Math.max(
              0,
              Number(scores[q][1]) || 0
            )
          ];
        }
      }

      game.updatedAt =
        new Date().toISOString();

      await saveGame(game);

      res.json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not update scores."
      });
    }
  }
);

/* =========================
   LOCK GAME
========================= */

app.post(
  "/api/games/:id/lock",
  requireOwner,
  async (req, res) => {
    try {
      const game =
        await getGame(req.params.id);

      if (!game) {
        return res.status(404).json({
          error: "Game not found."
        });
      }

      game.status =
        ["OPEN", "LOCKED", "FINAL"]
          .includes(req.body?.status)
          ? req.body.status
          : "LOCKED";

      game.updatedAt =
        new Date().toISOString();

      await saveGame(game);

      res.json({
        game
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not change game status."
      });
    }
  }
);

/* =========================
   PLAYERS
========================= */

app.get(
  "/api/players",
  requireOwner,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, username, role
         FROM users
         WHERE role = 'PLAYER'
         ORDER BY username`
      );

      res.json({
        players:
          result.rows.map(cleanUser)
      });
    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Could not load players."
      });
    }
  }
);

/* =========================
   CLEAN OLD SESSIONS
========================= */

async function cleanSessions() {
  try {
    await pool.query(
      `DELETE FROM sessions
       WHERE expires_at < $1`,
      [Date.now()]
    );
  } catch (error) {
    console.error(
      "Session cleanup error:",
      error
    );
  }
}

/* =========================
   STATIC WEBSITE
========================= */

app.use(
  express.static(__dirname)
);

app.get("*", (req, res) => {
  res.sendFile(
    path.join(
      __dirname,
      "index.html"
    )
  );
});

/* =========================
   START SERVER
========================= */

async function startServer() {
  try {
    await initDatabase();

    await cleanSessions();

    app.listen(
      PORT,
      () => {
        console.log(
          `Clubhouse Sports 2.0 running on port ${PORT}`
        );
      }
    );
  } catch (error) {
    console.error(
      "DATABASE STARTUP ERROR:",
      error
    );

    process.exit(1);
  }
}

startServer();