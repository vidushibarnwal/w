"use strict";

const express = require("express");
const Database = require("better-sqlite3");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const path = require("path");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = process.env.PORT || 5000;
const SECRET = process.env.SECRET_KEY || "sheguard-secret-change-in-prod";
const DB_PATH = process.env.DATABASE || path.join(__dirname, "sheguard.db");

/* ── Middleware ── */
app.use(express.json());
app.use(express.static(path.join(__dirname, "static")));

const limiter = rateLimit({ windowMs: 60_000, max: 60 });
app.use("/api/", limiter);

/* ── Database ── */
const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    number TEXT NOT NULL,
    relation TEXT DEFAULT 'Other',
    added_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sos_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    lat REAL, lng REAL,
    trigger TEXT DEFAULT 'manual',
    activated_at TEXT DEFAULT (datetime('now')),
    deactivated_at TEXT,
    active INTEGER DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS safe_walks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    destination TEXT,
    duration_min INTEGER NOT NULL,
    started_at TEXT DEFAULT (datetime('now')),
    status TEXT DEFAULT 'active',
    checkin_time TEXT
  );
  CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    lat REAL, lng REAL, accuracy REAL,
    recorded_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS trigger_words (
    user_id INTEGER PRIMARY KEY,
    word TEXT DEFAULT 'help'
  );
`);

/* ── Helpers ── */
const hash = s => crypto.createHmac("sha256", SECRET).update(s).digest("hex");
const sign = id => jwt.sign({ id }, SECRET, { expiresIn: "30d" });

function auth(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) return res.status(401).json({ message: "Login required" });
  try {
    const { id } = jwt.verify(token, SECRET);
    req.uid = id;
    next();
  } catch {
    res.status(401).json({ message: "Invalid token" });
  }
}

function buildWALinks(contacts, user, loc, trigger) {
  const mapLink = loc?.lat ? `https://maps.google.com/?q=${loc.lat},${loc.lng}` : "Location unavailable";
  const msg = encodeURIComponent(
    `SOS ALERT!\n${user.name} needs immediate help!\nLocation: ${mapLink}\nTriggered by: ${trigger.toUpperCase()}\nPlease respond immediately!`
  );
  return contacts.map(c => ({
    name: c.name,
    link: `https://wa.me/91${c.number.replace(/\D/g,"")}?text=${msg}`
  }));
}

/* ── AUTH ── */
app.post("/api/auth/register", (req, res) => {
  const { name, phone, pin } = req.body;
  if (!name || !phone || !pin) return res.status(400).json({ message: "All fields required" });
  const cleanPhone = String(phone).replace(/\D/g, "");
  if (cleanPhone.length !== 10) return res.status(400).json({ message: "Phone must be exactly 10 digits" });
  if (String(pin).length < 4) return res.status(400).json({ message: "PIN must be at least 4 digits" });
  try {
    const info = db.prepare("INSERT INTO users (name, phone, pin_hash) VALUES (?,?,?)")
      .run(name.trim(), cleanPhone, hash(String(pin)));
    res.json({ user_id: info.lastInsertRowid, name: name.trim(), token: sign(info.lastInsertRowid) });
  } catch (err) {
    if (err.message.includes("UNIQUE")) return res.status(400).json({ message: "This phone number is already registered" });
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/auth/login", (req, res) => {
  const { phone, pin } = req.body;
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const user = db.prepare("SELECT * FROM users WHERE phone = ?").get(cleanPhone);
  if (!user || user.pin_hash !== hash(String(pin || "")))
    return res.status(401).json({ message: "Invalid phone number or PIN" });
  res.json({ user_id: user.id, name: user.name, token: sign(user.id) });
});

app.get("/api/auth/me", auth, (req, res) => {
  const user = db.prepare("SELECT id, name, phone FROM users WHERE id = ?").get(req.uid);
  res.json(user);
});

app.get("/api/health", (req, res) => res.json({ status: "ok" }));

/* ── CONTACTS ── */
app.get("/api/contacts", auth, (req, res) => {
  const contacts = db.prepare("SELECT * FROM contacts WHERE user_id = ?").all(req.uid);
  res.json({ contacts });
});

app.post("/api/contacts", auth, (req, res) => {
  const { name, number, relation } = req.body;
  if (!name || !number) return res.status(400).json({ message: "Name and number required" });
  const cleanNum = String(number).replace(/\D/g, "");
  if (cleanNum.length !== 10) return res.status(400).json({ message: "Number must be exactly 10 digits" });
  const info = db.prepare("INSERT INTO contacts (user_id, name, number, relation) VALUES (?,?,?,?)")
    .run(req.uid, name.trim(), cleanNum, relation || "Other");
  const contact = db.prepare("SELECT * FROM contacts WHERE id = ?").get(info.lastInsertRowid);
  res.json({ contact_id: info.lastInsertRowid, contact });
});

app.delete("/api/contacts/:id", auth, (req, res) => {
  db.prepare("DELETE FROM contacts WHERE id = ? AND user_id = ?").run(req.params.id, req.uid);
  res.json({ ok: true });
});

/* ── SOS ── */
app.post("/api/sos/activate", auth, (req, res) => {
  const { lat, lng, trigger = "manual" } = req.body;
  const info = db.prepare("INSERT INTO sos_sessions (user_id, lat, lng, trigger) VALUES (?,?,?,?)")
    .run(req.uid, lat || null, lng || null, trigger);
  const user = db.prepare("SELECT name FROM users WHERE id = ?").get(req.uid);
  const contacts = db.prepare("SELECT * FROM contacts WHERE user_id = ?").all(req.uid);
  const whatsapp_links = buildWALinks(contacts, user, { lat, lng }, trigger);
  res.json({ session_id: info.lastInsertRowid, whatsapp_links });
});

app.post("/api/sos/deactivate", auth, (req, res) => {
  const { session_id } = req.body;
  db.prepare("UPDATE sos_sessions SET active=0, deactivated_at=datetime('now') WHERE id=? AND user_id=?")
    .run(session_id, req.uid);
  res.json({ ok: true });
});

app.post("/api/sos/heartbeat", auth, (req, res) => res.json({ ok: true }));

app.get("/api/sos/history", auth, (req, res) => {
  const history = db.prepare("SELECT * FROM sos_sessions WHERE user_id=? ORDER BY activated_at DESC LIMIT 20").all(req.uid);
  res.json({ history });
});

/* ── SAFE WALK ── */
app.post("/api/safewalk/start", auth, (req, res) => {
  const { duration_minutes, destination } = req.body;
  if (!duration_minutes) return res.status(400).json({ message: "Duration required" });
  const info = db.prepare("INSERT INTO safe_walks (user_id, destination, duration_min) VALUES (?,?,?)")
    .run(req.uid, destination || "", duration_minutes);
  res.json({ session_id: info.lastInsertRowid });
});

app.post("/api/safewalk/checkin", auth, (req, res) => {
  const { session_id } = req.body;
  db.prepare("UPDATE safe_walks SET status='completed', checkin_time=datetime('now') WHERE id=? AND user_id=?")
    .run(session_id, req.uid);
  res.json({ ok: true });
});

app.post("/api/safewalk/cancel", auth, (req, res) => {
  const { session_id } = req.body;
  db.prepare("UPDATE safe_walks SET status='cancelled' WHERE id=? AND user_id=?")
    .run(session_id, req.uid);
  res.json({ ok: true });
});

app.get("/api/safewalk/status/:id", auth, (req, res) => {
  const walk = db.prepare("SELECT * FROM safe_walks WHERE id=? AND user_id=?").get(req.params.id, req.uid);
  res.json({ walk });
});

/* ── LOCATION ── */
app.post("/api/location/update", auth, (req, res) => {
  const { lat, lng, accuracy } = req.body;
  db.prepare("INSERT INTO locations (user_id, lat, lng, accuracy) VALUES (?,?,?,?)")
    .run(req.uid, lat, lng, accuracy || null);
  res.json({ ok: true });
});

app.get("/api/location/latest", auth, (req, res) => {
  const loc = db.prepare("SELECT * FROM locations WHERE user_id=? ORDER BY recorded_at DESC LIMIT 1").get(req.uid);
  res.json({ location: loc });
});

/* ── TRIGGER WORD ── */
app.get("/api/trigger-word", auth, (req, res) => {
  const row = db.prepare("SELECT word FROM trigger_words WHERE user_id=?").get(req.uid);
  res.json({ trigger_word: row?.word || "help" });
});

app.post("/api/trigger-word", auth, (req, res) => {
  const { word } = req.body;
  if (!word) return res.status(400).json({ message: "Word required" });
  const w = word.toLowerCase().trim();
  db.prepare("INSERT INTO trigger_words (user_id, word) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET word=excluded.word")
    .run(req.uid, w);
  res.json({ trigger_word: w });
});

/* ── SERVE APP (catch-all for SPA, excludes /api/) ── */
app.get(/^(?!\/api\/).*$/, (req, res) => {
  res.sendFile(path.join(__dirname, "static", "index.html"));
});

app.listen(PORT, () => {
  console.log(`\n✅ SheGuard running → http://localhost:${PORT}\n`);
});