// ============================================================================
// NAKORN TRANG MAHOS TRAINING ONLINE — Cloudflare Worker + Durable Object v5.8.1
// Phase 2.7: POST /api/report — client error reports logged to Cloudflare Workers Logs
// v5.19: ...and a copy kept in the club store, so the teacher can read them in the app
// Phase 2.6 Stabilization (see CHANGELOG-v5.6.md):
//  - Server rebuilds every move tree from paths (TXT load, create, reset) — no trusted boards/ids
//  - Safe ids/colors, strict ephemeral validation, token sent as first WS message
//  - Match-mode referee protections, rejected moves trigger a resync, compact storage/wire format
// Phase 2.5 Hardening:
//  - Split DO SQLite storage keys (meta / line:* / ann:*) to prevent 128 KB key limit
//  - Seamless migration from legacy single "room" key
//  - Auto-cleanup TTL (72 hours of inactivity) coordinated with server clock alarms
//  - Anti-spam & rate limiting (IP room creation, WS size & rate limits, room caps)
//  - Host Transfer (transfer_host) + Offline Host Takeover (claim_host after 30s)
// ============================================================================
import { DurableObject } from "cloudflare:workers";
import * as Core from "../public/mahos-core.js";
export { ClubStore } from "./club.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Security, Anti-Spam & Storage Guardrails
const ROOM_TTL_MS = 72 * 60 * 60 * 1000;      // Auto-delete idle rooms after 72h
const HOST_OFFLINE_CLAIM_MS = 30 * 1000;      // Allow claim_host if Host offline >= 30s
const MAX_WS_MSG_BYTES = 160 * 1024;          // Hard cap per WebSocket message (load_txt only)
const MAX_WS_CMD_BYTES = 24 * 1024;           // Normal commands
const MAX_WS_EPHEMERAL_BYTES = 4 * 1024;      // Laser / live stroke / hop
const MAX_TXT_CHARS = 120 * 1024;             // TXT text sent to load_txt
const MAX_CREATE_BODY_BYTES = 256 * 1024;     // POST /api/rooms
const OBSERVER_PRUNE_MS = 10 * 60 * 1000;     // Offline observers can be pruned after 10 min when room is full
const OFFLINE_HIDE_MS = 60 * 1000;           // v5.17.1: someone offline this long drops off the member list
const UNAUTH_SOCKET_MS = 15 * 1000;           // Sockets must authenticate within 15 s
const TTL_RECHECK_MS = 60 * 60 * 1000;        // After TTL with sockets still open: re-check hourly (M3)
const MAX_PARTICIPANTS = 60;                  // Max members per room
const MAX_LINES = 40;                         // Max Move Tree variations per room
const MAX_MOVES_PER_LINE = 300;               // Max plies per line
const MAX_ANN_NODES = 60;                     // Max annotated board positions per room
const MAX_ANN_ITEMS = 120;                    // Max shapes per board position
const WS_RATE_WINDOW_MS = 5000;
const WS_MAX_DURABLE_PER_WIN = 30;
const WS_MAX_EPHEMERAL_PER_WIN = 200;

// v5.7.1: piece colour sets the client knows (public/js/state.js PALETTES). Unknown values are dropped.
const PALETTE_IDS = ["neo", "pearl", "classic", "blue", "green"];
function cleanPalette(v) {
  const id = String(v || "");
  return PALETTE_IDS.includes(id) ? id : "";
}

// Rate limiting (L4/M4): uses Cloudflare Rate Limiting bindings (CREATE_LIMITER / JOIN_LIMITER in
// wrangler.jsonc) when available, otherwise falls back to a per-isolate in-memory window.
const LIMIT_WINDOW_MS = 60 * 1000;
const FALLBACK_LIMITS = { create: 15, join: 30, report: 20, club: 10 };
const memBuckets = new Map();

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local";
}

function memoryRateLimit(key, max) {
  const now = Date.now();
  let bucket = memBuckets.get(key);
  if (!bucket || now - bucket.start >= LIMIT_WINDOW_MS) bucket = { start: now, count: 0 };
  bucket.count += 1;
  memBuckets.set(key, bucket);
  if (memBuckets.size > 1000) {
    for (const [k, v] of memBuckets.entries()) {
      if (now - v.start >= LIMIT_WINDOW_MS) memBuckets.delete(k);
    }
  }
  return bucket.count <= max;
}

export async function checkRateLimit(env, kind, request) {
  const ip = clientIp(request);
  const binding = kind === "create" ? env.CREATE_LIMITER : kind === "join" ? env.JOIN_LIMITER
    : kind === "club" ? env.CLUB_LIMITER : env.REPORT_LIMITER;
  if (binding && typeof binding.limit === "function") {
    try {
      const { success } = await binding.limit({ key: kind + ":" + ip });
      return !!success;
    } catch (_) { /* fall through to memory limiter */ }
  }
  return memoryRateLimit(kind + ":" + ip, FALLBACK_LIMITS[kind] || 15);
}

// L5: read the real body and check its byte length (content-length may be absent with chunked uploads)
async function readLimitedText(request, maxBytes) {
  const cl = Number(request.headers.get("content-length") || 0);
  if (cl > maxBytes) return { ok: false };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch (_) {}
      return { ok: false };
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return { ok: true, text: new TextDecoder().decode(buf) };
}

// ---------- Phase 2.7 (item 29): client error reports → Cloudflare Workers Logs ----------
// Students' phones POST small JSON reports to /api/report. They are written with console.log as an
// object, so Workers Logs indexes every field (filter on tag = "client_report" in the dashboard).
// No IP address, name or token is ever logged. Limits: 8 KB body, 20 reports/min per IP, and at most
// REPORT_ISOLATE_MAX per minute per Worker instance as a last guard against log floods.
const MAX_REPORT_BYTES = 8 * 1024;
const REPORT_ISOLATE_MAX = 300;
let reportWindow = { start: 0, count: 0 };

function cleanStr(v, max) {
  if (v === undefined || v === null) return "";
  // drop control characters (keeps Thai text), then cap the length
  const s = String(v).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function cleanNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

// Small flat object of short strings / numbers / booleans only
function cleanFlat(obj, maxKeys = 12) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (n >= maxKeys) break;
    const key = cleanStr(k, 24).replace(/[^A-Za-z0-9_]/g, "");
    if (!key) continue;
    if (typeof v === "number") out[key] = Number.isFinite(v) ? v : 0;
    else if (typeof v === "boolean") out[key] = v;
    else if (typeof v === "string") out[key] = cleanStr(v, 220);
    else continue;
    n++;
  }
  return out;
}

const REPORT_KINDS = new Set(["error", "rejection", "boot_fail", "ws", "sw", "feedback", "other"]);
const FEEDBACK_TOPICS = new Set(["stuck", "rules", "connection", "screen", "idea", "other"]);
const REPORT_ROLES = new Set(["host", "coach", "player", "observer", "local", "joining", ""]);

export function sanitizeReport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const kind = REPORT_KINDS.has(raw.kind) ? raw.kind : "other";
  const role = REPORT_ROLES.has(raw.role) ? raw.role : "other";
  const msg = cleanStr(raw.msg, 400);
  if (!msg) return null;
  const report = {
    tag: "client_report",
    kind,
    msg,
    appVersion: cleanStr(raw.v, 20),
    role,
    room: normalizeCode(raw.room),
    mode: cleanStr(raw.mode, 12),
    screen: cleanStr(raw.screen, 12),
    page: cleanStr(raw.page, 40),
    queued: raw.queued === true,
    dev: cleanFlat(raw.dev)
  };
  if (raw.stack) report.stack = cleanStr(raw.stack, 1500);
  if (raw.src) report.src = cleanStr(raw.src, 120);
  if (raw.line) report.line = cleanNum(raw.line);
  if (raw.col) report.col = cleanNum(raw.col);
  if (raw.data) report.data = cleanFlat(raw.data);
  if (raw.t) report.clientTime = cleanNum(raw.t);
  // v5.8.1: "แจ้งปัญหา" notes typed by teachers/students carry a short topic chosen from a list
  if (kind === "feedback") report.topic = FEEDBACK_TOPICS.has(raw.topic) ? raw.topic : "other";
  return report;
}

function isolateReportBudget() {
  const now = Date.now();
  if (now - reportWindow.start >= LIMIT_WINDOW_MS) reportWindow = { start: now, count: 0 };
  reportWindow.count += 1;
  return reportWindow.count <= REPORT_ISOLATE_MAX;
}

export async function handleReport(request, env, ctx) {
  // Only accept reports from our own pages (browsers always send Origin on POST)
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return new Response(null, { status: 403 });
  if (!(await checkRateLimit(env, "report", request)) || !isolateReportBudget()) {
    return new Response(null, { status: 429 });
  }
  const read = await readLimitedText(request, MAX_REPORT_BYTES);
  if (!read.ok) return new Response(null, { status: 413 });
  let raw = null;
  try { raw = JSON.parse(read.text || "null"); } catch (_) {}
  const report = sanitizeReport(raw);
  if (!report) return new Response(null, { status: 400 });
  report.serverVersion = Core.APP_VERSION;
  const cf = request.cf || {};
  if (cf.country) report.country = String(cf.country).slice(0, 4);
  // console.error for crashes so they show as "error" level in the dashboard; WS problems as warnings
  if (report.kind === "error" || report.kind === "rejection" || report.kind === "boot_fail") console.error(report);
  else if (report.kind === "feedback") console.log(report);
  else console.warn(report);
  // v5.19: keep a copy for the teacher's "รายงานปัญหา" list (club store, teacher sign-in to read)
  if (env.CLUB_STORE) {
    const { tag, ...copy } = report;
    const save = env.CLUB_STORE.get(env.CLUB_STORE.idFromName("club"))
      .fetch(new Request("https://club.internal/_inbox/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(copy) }))
      .catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(save); else await save;
  }
  return new Response(null, { status: 204 });
}

function generateRoomCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 6; i++) out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return out;
}

function normalizeCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Health check
    if (path === "/api/health") {
      return jsonResponse({
        ok: true,
        version: Core.APP_VERSION,
        engine: "cloudflare-do-sqlite-split",
        ttlHours: 72
      });
    }

    // Phase 2.7: client error reports (see handleReport)
    if (path === "/api/report") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      return handleReport(request, env, ctx);
    }

    // v5.18 (Phase 3): club athlete records — one store for the club, read by the teacher only
    if (path.startsWith("/api/club/")) {
      if (!env.CLUB_STORE) return jsonResponse({ ok: false, message: "ระบบข้อมูลนักกีฬายังไม่เปิดใช้" }, 503);
      // v5.19: the report inbox is for this Worker only (handleReport), never for browsers
      if (path.startsWith("/api/club/_")) return jsonResponse({ ok: false, message: "ไม่พบ" }, 404);
      // guessing passwords / PINs: per-IP limit on top of the store's own lockout
      if (/^\/api\/club\/(login|setup|link)$/.test(path) && !(await checkRateLimit(env, "club", request))) {
        return jsonResponse({ ok: false, message: "ลองถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" }, 429);
      }
      const stub = env.CLUB_STORE.get(env.CLUB_STORE.idFromName("club"));
      return stub.fetch(new Request("https://club.internal" + path + url.search, request));
    }

    // Create a new room
    if (path === "/api/rooms" && request.method === "POST") {
      if (!(await checkRateLimit(env, "create", request))) {
        return jsonResponse({ ok: false, message: "สร้างห้องถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" }, 429);
      }
      const read = await readLimitedText(request, MAX_CREATE_BODY_BYTES);
      if (!read.ok) {
        return jsonResponse({ ok: false, message: "ขนาดข้อมูลใหญ่เกินกำหนด" }, 413);
      }
      let body = {};
      try { body = JSON.parse(read.text || "{}") || {}; } catch (_) {}
      if (typeof body !== "object" || Array.isArray(body)) body = {};
      const code = generateRoomCode();
      const id = env.MAHOS_ROOM.idFromName(code);
      const stub = env.MAHOS_ROOM.get(id);
      return stub.fetch(new Request("https://room.internal/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, code })
      }));
    }

    // Lobby info / Join room
    const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9-]+)(\/join)?$/);
    if (roomMatch) {
      const code = normalizeCode(roomMatch[1]);
      if (!code) return jsonResponse({ ok: false, message: "รหัสห้องไม่ถูกต้อง" }, 400);
      const id = env.MAHOS_ROOM.idFromName(code);
      const stub = env.MAHOS_ROOM.get(id);
      if (roomMatch[2] === "/join" && request.method === "POST") {
        if (!(await checkRateLimit(env, "join", request))) {
          return jsonResponse({ ok: false, message: "เข้าร่วมห้องถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" }, 429);
        }
        const read = await readLimitedText(request, 4 * 1024);
        if (!read.ok) return jsonResponse({ ok: false, message: "ขนาดข้อมูลใหญ่เกินกำหนด" }, 413);
        return stub.fetch(new Request("https://room.internal/join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: read.text || "{}"
        }));
      }
      if (!roomMatch[2] && request.method === "GET") {
        return stub.fetch(new Request("https://room.internal/lobby"));
      }
    }

    // WebSocket upgrade: /ws/:code  (v5.6: token is sent as the first message, not in the URL)
    const wsMatch = path.match(/^\/ws\/([A-Za-z0-9-]+)$/);
    if (wsMatch) {
      const code = normalizeCode(wsMatch[1]);
      const id = env.MAHOS_ROOM.idFromName(code);
      const stub = env.MAHOS_ROOM.get(id);
      const wsUrl = new URL("https://room.internal/ws");
      // Legacy clients (v5.5 cached by the service worker) still send ?token=; keep accepting it for one version.
      const legacyToken = url.searchParams.get("token");
      if (legacyToken) wsUrl.searchParams.set("token", legacyToken);
      return stub.fetch(new Request(wsUrl.toString(), request));
    }

    // Static assets (public/index.html, public/mahos-core.js, public/js/*, etc.)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  }
};

// ============================================================================
// DURABLE OBJECT: MahosRoom (Split-Key SQLite Persistence + Unified Alarms)
// ============================================================================

const BADGES = ["★", "!", "?"];

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000 : 0;
}

function sqIndex(v) {
  return Number.isInteger(v) && v >= 0 && v <= 31 ? v : -1;
}

function stateAt(line, ptr) {
  if (!line || ptr < 0 || !line.moves[ptr]) {
    return { board: (line ? line.baseBoard : Core.initialBoard()).slice(), turn: line ? line.baseTurn : "red", lastMove: null };
  }
  const m = line.moves[ptr];
  return {
    board: m.afterBoard.slice(),
    turn: m.turnAfter,
    lastMove: { from: m.path[Math.max(0, m.path.length - 2)], to: m.path[m.path.length - 1] }
  };
}

// v5.12.1: tell the teacher's screen which of its history steps this update answers
export function navEcho(msg, actor) {
  const seq = Number(msg && msg.navSeq);
  if (!actor || !Number.isInteger(seq) || seq < 1 || seq > 1e9) return {};
  return { lastEvent: "navigate", navBy: actor.memberId, navSeq: seq };
}

// H2/M6: rebuild ephemeral payloads from scratch so nothing user-controlled reaches other screens raw.
export function sanitizeEphemeral(kind, data) {
  if (kind === "laser") {
    if (!data || typeof data !== "object") return { ok: true, data: null };
    return { ok: true, data: { x: clamp01(data.x), y: clamp01(data.y) } };
  }
  if (kind === "stroke") {
    if (!data || typeof data !== "object") return { ok: true, data: null };
    if (!["pen", "arrow", "circle"].includes(data.type)) return { ok: false };
    const pt = (p) => ({ x: clamp01(p && p.x), y: clamp01(p && p.y) });
    return {
      ok: true,
      data: {
        type: data.type,
        color: Core.safeColor(data.color),
        start: pt(data.start),
        cur: pt(data.cur),
        points: data.type === "pen" ? Core.simplifyPenPoints(Array.isArray(data.points) ? data.points.slice(-400) : [], 0.006, 80) : []
      }
    };
  }
  if (kind === "hop") {
    if (!data || typeof data !== "object") return { ok: false };
    const from = sqIndex(data.from), to = sqIndex(data.to);
    if (from < 0 || to < 0 || from === to) return { ok: false };
    const captured = sqIndex(data.captured);
    return { ok: true, data: { from, to, captured } };
  }
  return { ok: false };
}

export class MahosRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.wsRates = new Map();
  }

  // ---------------- SPLIT STORAGE LAYER ----------------
  async loadRoom() {
    if (this.room) { this.endPracticeTeaching(this.room); return this.room; }

    // 1) Split-key schema ("meta", "line:*", "ann:*")
    const meta = await this.ctx.storage.get("meta");
    if (meta && typeof meta === "object") {
      const lineIds = Array.isArray(meta.lineIds) ? meta.lineIds : ["main"];
      const annKeys = Array.isArray(meta.annKeys) ? meta.annKeys : [];
      const keysToRead = [
        ...lineIds.map(id => "line:" + id),
        ...annKeys.map(k => "ann:" + k)
      ];
      const map = keysToRead.length ? await this.ctx.storage.get(keysToRead) : new Map();

      const lines = {};
      for (const id of lineIds) {
        const line = map.get("line:" + id);
        if (line) lines[id] = line;
      }
      if (!lines.main) {
        lines.main = Core.newLine("main", "แนวหลัก", meta.board || Core.initialBoard(), meta.turn || "red");
      }
      Core.hydrateLines(lines); // v5.6 compact storage: restore beforeBoard

      const annotationSets = {};
      for (const k of annKeys) {
        const items = map.get("ann:" + k);
        if (Array.isArray(items) && items.length) annotationSets[k] = items;
      }

      this.room = {
        ...meta,
        lines,
        annotationSets,
        seatLabels: meta.seatLabels || { red: "", black: "" },
        hostOfflineSince: meta.hostOfflineSince || 0,
        lastActivityAt: meta.lastActivityAt || meta.updatedAt || Date.now(),
        linesRev: meta.linesRev || 1,
        annRev: meta.annRev || 1,
        recentMutationIds: Array.isArray(meta.recentMutationIds) ? meta.recentMutationIds : []
      };
      delete this.room.lineIds;
      delete this.room.annKeys;
      this.endPracticeTeaching(this.room);
      return this.room;
    }

    // 2) Fallback & auto-migration from legacy v5.3 single "room" key
    const legacy = await this.ctx.storage.get("room");
    if (legacy && typeof legacy === "object") {
      this.room = {
        ...legacy,
        seatLabels: legacy.seatLabels || { red: "", black: "" },
        hostOfflineSince: legacy.hostOfflineSince || 0,
        lastActivityAt: legacy.lastActivityAt || legacy.updatedAt || Date.now(),
        linesRev: 1,
        annRev: 1,
        recentMutationIds: Array.isArray(legacy.recentMutationIds) ? legacy.recentMutationIds : []
      };
      Core.hydrateLines(this.room.lines || {});
      await this.saveRoom({ all: true, removeLegacy: true });
      return this.room;
    }

    return null;
  }

  async saveRoom(dirty = { meta: true }) {
    if (!this.room) return;
    const now = Date.now();
    this.room.updatedAt = now;
    this.room.lastActivityAt = now;

    const lineIds = Object.keys(this.room.lines || {});
    const annKeys = Object.keys(this.room.annotationSets || {}).filter(
      k => Array.isArray(this.room.annotationSets[k]) && this.room.annotationSets[k].length > 0
    );

    const compactLine = (line) => Core.compactLines({ x: line }).x; // M2: drop beforeBoard
    const writes = {};
    if (dirty.all || dirty.meta) {
      const { lines, annotationSets, ...metaRest } = this.room;
      writes["meta"] = { ...metaRest, lineIds, annKeys };
    }

    if (dirty.all) {
      for (const id of lineIds) writes["line:" + id] = compactLine(this.room.lines[id]);
      for (const k of annKeys) writes["ann:" + k] = this.room.annotationSets[k];
    } else {
      if (Array.isArray(dirty.lineIds)) {
        for (const id of dirty.lineIds) {
          if (Core.hasLine(this.room.lines, id)) writes["line:" + id] = compactLine(this.room.lines[id]);
        }
      }
      if (Array.isArray(dirty.annKeys)) {
        for (const k of dirty.annKeys) {
          const items = this.room.annotationSets[k];
          if (Array.isArray(items) && items.length) writes["ann:" + k] = items;
        }
      }
    }

    const deletes = [];
    if (dirty.removeLegacy) deletes.push("room");
    if (Array.isArray(dirty.deleteKeys)) {
      for (const dk of dirty.deleteKeys) deletes.push(dk);
    }
    if (Array.isArray(dirty.annKeys)) {
      for (const k of dirty.annKeys) {
        const items = this.room.annotationSets[k];
        if (!Array.isArray(items) || !items.length) deletes.push("ann:" + k);
      }
    }

    if (Object.keys(writes).length) await this.ctx.storage.put(writes);
    if (deletes.length) await this.ctx.storage.delete(deletes);
  }

  // ---------------- CLOCK + AUTO-CLEANUP TTL UNIFIED ALARM ----------------
  defaultClock(cfg = {}) {
    const type = ["none", "perMove", "total"].includes(cfg.type) ? cfg.type : "none";
    const baseSec = Math.max(0, Math.min(7200, Math.floor(Number(cfg.baseSec) || 0)));
    const incSec = Math.max(0, Math.min(300, Math.floor(Number(cfg.incSec) || 0)));
    const ms = baseSec * 1000;
    return {
      type: baseSec > 0 ? type : "none",
      baseSec,
      incSec,
      redMs: ms,
      blackMs: ms,
      runningSince: 0,
      paused: true
    };
  }

  isClockActive(room) {
    return room.clock.type !== "none" &&
      room.sessionStarted &&
      room.status === "playing" &&
      !room.coachMode.active &&
      !room.clock.paused;
  }

  syncClockBeforeChange(room, now = Date.now()) {
    if (!this.isClockActive(room) || !room.clock.runningSince) return false;
    const elapsed = Math.max(0, now - room.clock.runningSince);
    const key = room.turn === "red" ? "redMs" : "blackMs";
    room.clock[key] = Math.max(0, room.clock[key] - elapsed);
    room.clock.runningSince = now;
    if (room.clock[key] <= 0) {
      room.status = "finished";
      room.result = room.turn === "red" ? "ฝ่าย B ชนะ (ฝ่าย A หมดเวลา)" : "ฝ่าย A ชนะ (ฝ่าย B หมดเวลา)";
      room.clock.paused = true;
      room.clock.runningSince = 0;
      return true;
    }
    return false;
  }

  // v5.8: move the real game to (lineId, pointer). The game is "playing" again unless that
  // position is itself a finished one (no moves left, repetition, 32-ply count).
  setLivePosition(room, lineId, pointer, now) {
    const line = Core.hasLine(room.lines, lineId) ? room.lines[lineId] : room.lines.main;
    const p = Number(pointer);
    const ptr = Number.isFinite(p) ? Math.max(-1, Math.min(line.moves.length - 1, Math.floor(p))) : -1;
    const st = stateAt(line, ptr);
    room.activeLineId = line.id;
    room.pointer = ptr;
    room.board = st.board;
    room.turn = st.turn;
    room.lastMove = st.lastMove;
    room.decision = { offer: null };
    const outcome = Core.rulesOutcome(room.board, room.turn, Core.chronologyMoves(room.lines, line.id, ptr));
    room.status = outcome.done ? "finished" : "playing";
    room.result = outcome.done ? outcome.result : "";
    if (outcome.done) {
      room.clock.paused = true;
      room.clock.runningSince = 0;
    } else {
      this.resumeClock(room, now, true);
    }
  }

  // v5.12.3: practice rooms have one board only (no separate teaching board). A practice room that
  // is still showing a teaching board (made before this version) carries on the real game from
  // the position on that board, the same as the old "เล่นต่อจากตรงนี้".
  endPracticeTeaching(room, now = Date.now()) {
    if (!room || room.mode === "match" || !room.coachMode || !room.coachMode.active) return false;
    room.coachMode.active = false;
    if (Core.hasLine(room.lines, room.coachMode.lineId)) {
      this.setLivePosition(room, room.coachMode.lineId, room.coachMode.pointer, now);
    }
    room.coachMode = { active: false, presenterId: null, lineId: room.activeLineId, pointer: room.pointer };
    return true;
  }

  // Resume the clock after the game returns to "playing" (L7)
  resumeClock(room, now, resetPerMove = true) {
    if (room.clock.type === "none") return;
    if (room.clock.type === "perMove" && resetPerMove) {
      room.clock.redMs = room.clock.baseSec * 1000;
      room.clock.blackMs = room.clock.baseSec * 1000;
    }
    if (room.sessionStarted && room.status === "playing" && !room.coachMode.active) {
      room.clock.paused = false;
      room.clock.runningSince = now;
    } else {
      room.clock.paused = true;
      room.clock.runningSince = 0;
    }
  }

  socketsInfo() {
    const authed = [];
    const unauth = [];
    for (const ws of this.ctx.getWebSockets()) {
      let att = null;
      try { att = ws.deserializeAttachment(); } catch (_) {}
      if (att && att.memberId) authed.push({ ws, att });
      else unauth.push({ ws, att: att || {} });
    }
    return { authed, unauth };
  }

  async scheduleNextAlarm(room, closingWs = null) {
    const now = Date.now();
    const ttlDeadline = (room.lastActivityAt || room.updatedAt || now) + ROOM_TTL_MS;
    // M3: once the TTL has passed but tabs are still open, re-check hourly instead of every second
    let nextAt = ttlDeadline <= now ? now + TTL_RECHECK_MS : ttlDeadline;

    if (this.isClockActive(room) && room.clock.runningSince) {
      const rem = room.turn === "red" ? room.clock.redMs : room.clock.blackMs;
      if (rem > 0) nextAt = Math.min(nextAt, room.clock.runningSince + rem + 150);
    }
    // v5.17.1: wake up when an offline member's grace time ends, so their name leaves everyone's list
    const online = this.getOnlineMemberIds(closingWs); // a closing socket can still be listed
    for (const p of Object.values(room.participants || {})) {
      if (online.has(p.memberId) || !this.keepsHiddenWhenOffline(room, p)) continue;
      const hideAt = (p.lastSeenAt || p.joinedAt || 0) + OFFLINE_HIDE_MS;
      if (hideAt > now) nextAt = Math.min(nextAt, hideAt + 300);
    }
    const { unauth } = this.socketsInfo();
    for (const { att } of unauth) {
      nextAt = Math.min(nextAt, (att.at || now) + UNAUTH_SOCKET_MS + 500);
    }
    await this.ctx.storage.setAlarm(Math.max(now + 1000, nextAt));
  }

  async alarm() {
    const now = Date.now();
    // 0) Close sockets that never authenticated
    for (const { ws, att } of this.socketsInfo().unauth) {
      if (now - (att.at || 0) >= UNAUTH_SOCKET_MS) {
        try { ws.close(4401, "Auth timeout"); } catch (_) {}
      }
    }

    const room = await this.loadRoom();
    if (!room) return;

    // 1) Game clock expiry
    if (this.syncClockBeforeChange(room, now)) {
      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room, { lastEvent: "clock_expired", result: room.result }, { lines: false, ann: false });
      await this.scheduleNextAlarm(room);
      return;
    }

    // 2) 72-hour idle TTL cleanup (only when no authenticated sockets remain)
    const lastActive = room.lastActivityAt || room.updatedAt || 0;
    if (this.socketsInfo().authed.length === 0 && now >= lastActive + ROOM_TTL_MS) {
      await this.ctx.storage.deleteAll();
      this.room = null;
      this.wsRates.clear();
      return;
    }

    // 3) v5.17.1: names of people who went offline leave the member list once their grace time is over
    if (this.listedKey(room, this.getOnlineMemberIds(), now) !== this.lastListedKey) {
      this.broadcastState(room, {}, { lines: false, ann: false });
    }

    // 4) Otherwise reschedule
    await this.scheduleNextAlarm(room);
  }

  // ---------------- HELPERS, PRESENCE & RATE LIMITING ----------------
  cleanName(v, fallback = "ผู้เล่น") {
    return String(v || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 40) || fallback;
  }

  checkWsRate(ws, isEphemeral) {
    const now = Date.now();
    let rec = this.wsRates.get(ws);
    if (!rec || now - rec.winStart >= WS_RATE_WINDOW_MS) {
      rec = { winStart: now, durable: 0, ephemeral: 0 };
      this.wsRates.set(ws, rec);
    }
    if (isEphemeral) {
      rec.ephemeral += 1;
      return rec.ephemeral <= WS_MAX_EPHEMERAL_PER_WIN;
    }
    rec.durable += 1;
    return rec.durable <= WS_MAX_DURABLE_PER_WIN;
  }

  getOnlineMemberIds(exceptWs = null) {
    const set = new Set();
    for (const { ws, att } of this.socketsInfo().authed) if (ws !== exceptWs) set.add(att.memberId);
    return set;
  }

  findParticipantByToken(room, token) {
    if (!room || !token || typeof token !== "string") return null;
    for (const p of Object.values(room.participants)) {
      if (p.token === token) return p;
    }
    return null;
  }

  // v5.17.1: the Host and the two seated players always stay on the list (their seats show offline);
  // anyone else who is offline drops off after OFFLINE_HIDE_MS. Their record (and token) stays, so a
  // reconnecting phone comes back under the same name.
  keepsHiddenWhenOffline(room, p) {
    return p.memberId !== room.hostMemberId && !(p.seat && room.seats[p.seat] === p.memberId);
  }

  isListed(room, p, onlineSet, now = Date.now()) {
    if (onlineSet.has(p.memberId) || !this.keepsHiddenWhenOffline(room, p)) return true;
    return now - (p.lastSeenAt || p.joinedAt || 0) < OFFLINE_HIDE_MS;
  }

  listedKey(room, onlineSet, now = Date.now()) {
    return Object.values(room.participants)
      .filter(p => this.isListed(room, p, onlineSet, now))
      .map(p => p.memberId + (onlineSet.has(p.memberId) ? "+" : "-")).sort().join(",");
  }

  isPrivileged(p) {
    return !!p && (p.role === "host" || p.role === "coach");
  }

  isMatchLive(room) {
    return room.mode === "match" && room.sessionStarted && room.status === "playing";
  }

  canActorMoveNow(room, actor) {
    if (room.coachMode.active) return this.isPrivileged(actor);
    if (!room.sessionStarted || room.status !== "playing") return false;
    if (this.isPrivileged(actor) && room.mode === "practice") return true;
    return !!actor.seat && actor.seat === room.turn;
  }

  meFor(room, memberId) {
    const p = memberId ? room.participants[memberId] : null;
    return p ? {
      memberId: p.memberId,
      name: p.name,
      role: p.role,
      seat: p.seat || null,
      ready: !!p.ready,
      isHost: p.memberId === room.hostMemberId
    } : null;
  }

  // L9: shared part is computed once per broadcast; lines/annotations only when they changed.
  publicRoom(room, viewerMemberId = null, opts = {}) {
    const onlineSet = opts.onlineSet || this.getOnlineMemberIds();
    const includeLines = opts.lines !== false;
    const includeAnn = opts.ann !== false;
    const hostOnline = onlineSet.has(room.hostMemberId);
    const now = Date.now();
    const participants = Object.values(room.participants).filter(p => this.isListed(room, p, onlineSet, now)).map(p => ({
      memberId: p.memberId,
      name: p.name,
      role: p.role,
      seat: p.seat || null,
      ready: !!p.ready,
      online: onlineSet.has(p.memberId),
      isHost: p.memberId === room.hostMemberId
    })).sort((a, b) => (b.isHost - a.isHost) || ((a.seat ? 0 : 1) - (b.seat ? 0 : 1)) || a.name.localeCompare(b.name, "th"));

    const seatPack = (id) => {
      const p = id ? room.participants[id] : null;
      return p ? { memberId: p.memberId, name: p.name, role: p.role, ready: !!p.ready, online: onlineSet.has(p.memberId) } : null;
    };

    const out = {
      code: room.code,
      version: room.version,
      appVersion: Core.APP_VERSION,
      serverNow: Date.now(),
      mode: room.mode,
      goal: room.goal,
      title: room.title,
      notes: room.notes,
      meetUrl: room.meetUrl || "",
      palette: cleanPalette(room.palette) || "neo", // rooms made before v5.7.1 start on the default set
      joinPolicy: room.joinPolicy,
      sessionStarted: !!room.sessionStarted,
      board: room.board,
      turn: room.turn,
      linesRev: room.linesRev || 1,
      annRev: room.annRev || 1,
      activeLineId: room.activeLineId,
      pointer: room.pointer,
      lastMove: room.lastMove,
      status: room.status,
      result: room.result,
      coachMode: room.coachMode,
      decision: room.decision,
      clock: room.clock,
      seats: { red: seatPack(room.seats.red), black: seatPack(room.seats.black) },
      seatLabels: room.seatLabels || { red: "", black: "" },
      hostOnline,
      hostOfflineSince: hostOnline ? 0 : (room.hostOfflineSince || room.createdAt || 0),
      participants,
      observerCount: participants.filter(p => !p.seat && p.role === "observer").length,
      memberCount: participants.length,
      me: this.meFor(room, viewerMemberId)
    };
    if (opts.legacy) out.lines = room.lines; // v5.5 clients need full moves (beforeBoard) in every state
    else if (includeLines) out.lines = Core.compactLines(room.lines); // beforeBoard rebuilt client-side
    if (opts.legacy) out.annotationSets = room.annotationSets || {};
    if (includeAnn && !opts.legacy) out.annotationSets = room.annotationSets || {};
    return out;
  }

  sendJson(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }

  sendFullState(ws, room, memberId, extra = {}) {
    let legacy = false;
    try { legacy = !!(ws.deserializeAttachment() || {}).legacy; } catch (_) {}
    this.sendJson(ws, { type: "state", room: this.publicRoom(room, memberId, { legacy }), ...extra });
  }

  broadcast(payloadObj, excludeWs = null) {
    const raw = JSON.stringify(payloadObj);
    for (const { ws } of this.socketsInfo().authed) {
      if (ws === excludeWs) continue;
      try { ws.send(raw); } catch (_) {}
    }
  }

  broadcastState(room, extra = {}, changed = { lines: true, ann: true }) {
    const authed = this.socketsInfo().authed.filter(x => x.ws !== changed.excludeWs);
    if (!authed.length) return;
    const onlineSet = new Set(authed.map(x => x.att.memberId));
    const base = this.publicRoom(room, null, { onlineSet, lines: changed.lines !== false, ann: changed.ann !== false });
    delete base.me;
    this.lastListedKey = this.listedKey(room, onlineSet);
    const roomJson = JSON.stringify(base);
    const extraJson = JSON.stringify(extra);
    const extraTail = extraJson === "{}" ? "" : "," + extraJson.slice(1, -1);
    for (const { ws, att } of authed) {
      if (att.legacy) {
        // Tabs still running v5.5 (opened before the deploy) keep receiving the old full format
        try { ws.send(JSON.stringify({ type: "state", room: this.publicRoom(room, att.memberId, { onlineSet, legacy: true }), ...extra })); } catch (_) {}
        continue;
      }
      const me = JSON.stringify(this.meFor(room, att.memberId));
      try {
        ws.send(`{"type":"state","room":${roomJson.slice(0, -1)},"me":${me}}${extraTail}}`);
      } catch (_) {}
    }
  }

  // Remap + sanitize annotation sets against a rebuilt line tree (H1)
  sanitizeIncomingAnnotationSets(rawSets, idMap = null, lines = null) {
    const out = {};
    if (!rawSets || typeof rawSets !== "object") return out;
    let count = 0;
    for (const [k, items] of Object.entries(rawSets)) {
      if (count >= MAX_ANN_NODES) break;
      let key = Core.safeAnnKey(k);
      if (!key && idMap) {
        const at = String(k).lastIndexOf("@");
        if (at > 0 && idMap[k.slice(0, at)]) key = Core.safeAnnKey(idMap[k.slice(0, at)] + k.slice(at));
      } else if (key && idMap) {
        const [lid, ptr] = key.split("@");
        key = idMap[lid] ? Core.safeAnnKey(idMap[lid] + "@" + ptr) : "";
      }
      if (!key) continue;
      if (lines && !Core.hasLine(lines, key.split("@")[0])) continue;
      const cleaned = Core.sanitizeAnnotations(items, MAX_ANN_ITEMS);
      if (cleaned.length) {
        out[key] = cleaned;
        count++;
      }
    }
    return out;
  }

  // Build lines + position from untrusted input (create / reset_board / load_txt). M1/M7/H1/L6.
  buildPosition(rawLines, board, turn, activeLineId, pointer, defaultToEnd = false) {
    const initBoard = Core.validBoard(board) ? board.slice() : Core.initialBoard();
    const initTurn = turn === "black" ? "black" : "red";
    const { lines, idMap } = Core.rebuildLinesFromInput(rawLines && typeof rawLines === "object" && rawLines.main ? rawLines : null, {
      maxLines: MAX_LINES,
      maxMoves: MAX_MOVES_PER_LINE,
      fallbackBoard: initBoard,
      fallbackTurn: initTurn
    });
    const lid = typeof activeLineId === "string" && idMap[activeLineId] ? idMap[activeLineId] : "main";
    const line = lines[lid];
    const ptr = Number.isInteger(pointer)
      ? Math.max(-1, Math.min(line.moves.length - 1, pointer))
      : (defaultToEnd ? line.moves.length - 1 : -1);
    return { lines, idMap, activeLineId: lid, pointer: ptr, ...stateAt(line, ptr) };
  }

  pruneOfflineObservers(room, now) {
    const online = this.getOnlineMemberIds();
    const removable = Object.values(room.participants)
      .filter(p => p.memberId !== room.hostMemberId && !p.seat && p.role === "observer" && !online.has(p.memberId) &&
        now - (p.lastSeenAt || p.joinedAt || 0) >= OBSERVER_PRUNE_MS)
      .sort((a, b) => (a.lastSeenAt || a.joinedAt || 0) - (b.lastSeenAt || b.joinedAt || 0));
    let removed = 0;
    for (const p of removable) {
      if (Object.keys(room.participants).length < MAX_PARTICIPANTS) break;
      delete room.participants[p.memberId];
      removed++;
    }
    return removed;
  }

  // ---------------- HTTP & WEBSOCKET HANDLERS ----------------
  async fetch(request) {
    const url = new URL(request.url);

    // 1. Create room
    if (url.pathname === "/create" && request.method === "POST") {
      let body = {};
      try { body = (await request.json()) || {}; } catch (_) {}
      const code = normalizeCode(body.code);
      const now = Date.now();
      const memberId = "M-" + crypto.randomUUID().slice(0, 10);
      const token = crypto.randomUUID();
      const mode = body.mode === "match" ? "match" : "practice";
      const pos = this.buildPosition(body.lines, body.board, body.turn, body.activeLineId, body.pointer, false);

      const host = {
        memberId,
        token,
        name: this.cleanName(body.hostName, "ผู้สร้างห้อง"),
        role: "host",
        seat: body.hostSeat === null ? null : "red",
        ready: mode !== "match",
        joinedAt: now,
        lastSeenAt: now
      };

      const clock = this.defaultClock(body.clock || (mode === "match" ? { type: "perMove", baseSec: 120, incSec: 0 } : { type: "none", baseSec: 0 }));
      const sessionStarted = mode !== "match";
      if (sessionStarted && clock.type !== "none") {
        clock.paused = false;
        clock.runningSince = now;
      }

      this.room = {
        code,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
        version: 1,
        linesRev: 1,
        annRev: 1,
        hostMemberId: memberId,
        hostOfflineSince: now, // L1: Host has not connected yet; cleared when the Host's socket authenticates
        mode,
        goal: String(body.goal || "ฝึกอิสระ").slice(0, 80),
        title: String(body.title || "ห้องฝึกซ้อมออนไลน์").slice(0, 120),
        notes: String(body.notes || "").slice(0, 4000),
        meetUrl: String(body.meetUrl || "").trim().slice(0, 300),
        palette: cleanPalette(body.palette) || "neo", // v5.7.1: the room's piece colours, chosen by the teacher
        joinPolicy: "choose",
        sessionStarted,
        board: pos.board,
        turn: pos.turn,
        lines: pos.lines,
        activeLineId: pos.activeLineId,
        pointer: pos.pointer,
        lastMove: pos.lastMove,
        status: "playing",
        result: "",
        annotationSets: this.sanitizeIncomingAnnotationSets(body.annotationSets, pos.idMap, pos.lines),
        coachMode: { active: false, presenterId: null, lineId: pos.activeLineId, pointer: pos.pointer },
        decision: { offer: null },
        clock,
        seats: { red: host.seat === "red" ? memberId : null, black: null },
        seatLabels: { red: "", black: "" },
        participants: { [memberId]: host },
        recentMutationIds: []
      };

      await this.saveRoom({ all: true });
      await this.scheduleNextAlarm(this.room);
      return jsonResponse({ ok: true, code, token, memberId, room: this.publicRoom(this.room, memberId) });
    }

    // 2. Lobby preview
    if (url.pathname === "/lobby") {
      const room = await this.loadRoom();
      if (!room) return jsonResponse({ ok: false, message: "ไม่พบห้อง หรือรหัสห้องหมดอายุแล้ว" }, 404);
      const pub = this.publicRoom(room, null, { lines: false, ann: false });
      const host = room.participants[room.hostMemberId];
      return jsonResponse({
        ok: true,
        lobby: {
          code: room.code,
          hostName: host ? host.name : "Host",
          mode: room.mode,
          goal: room.goal,
          joinPolicy: room.joinPolicy,
          seats: pub.seats,
          seatLabels: pub.seatLabels,
          observerCount: pub.observerCount,
          memberCount: pub.memberCount,
          playerSlots: (room.seats.red ? 0 : 1) + (room.seats.black ? 0 : 1),
          clock: room.clock,
          hasMeetUrl: !!room.meetUrl
        }
      });
    }

    // 3. Join room
    if (url.pathname === "/join" && request.method === "POST") {
      const room = await this.loadRoom();
      if (!room) return jsonResponse({ ok: false, message: "ไม่พบห้อง หรือรหัสห้องหมดอายุแล้ว" }, 404);
      const now = Date.now();
      if (Object.keys(room.participants).length >= MAX_PARTICIPANTS) {
        this.pruneOfflineObservers(room, now); // M4: free seats held by long-gone observers
      }
      if (Object.keys(room.participants).length >= MAX_PARTICIPANTS) {
        return jsonResponse({ ok: false, message: `ห้องเต็มแล้ว (รองรับสูงสุด ${MAX_PARTICIPANTS} คน)` }, 403);
      }

      let body = {};
      try { body = (await request.json()) || {}; } catch (_) {}
      const memberId = "M-" + crypto.randomUUID().slice(0, 10);
      const token = crypto.randomUUID();
      let desiredRole = body.desiredRole === "observer" ? "observer" : "player";
      if (room.joinPolicy === "observer-only") desiredRole = "observer";

      let seat = null;
      if (desiredRole === "player") {
        if (!room.seats.red) seat = "red";
        else if (!room.seats.black) seat = "black";
        else desiredRole = "observer";
      }

      room.participants[memberId] = {
        memberId,
        token,
        name: this.cleanName(body.name, seat ? (seat === "red" ? "ผู้เล่น A" : "ผู้เล่น B") : "ผู้ชม"),
        role: seat ? "player" : "observer",
        seat,
        ready: false,
        joinedAt: now,
        lastSeenAt: now
      };
      if (seat) room.seats[seat] = memberId;
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, {}, { lines: false, ann: false });
      return jsonResponse({ ok: true, code: room.code, token, memberId, room: this.publicRoom(room, memberId) });
    }

    // 4. WebSocket upgrade (authentication happens with the first message: { type: "auth", token })
    if (url.pathname === "/ws") {
      const room = await this.loadRoom();
      if (!room) return new Response("Room not found", { status: 404 });
      const legacyToken = url.searchParams.get("token") || "";
      if (legacyToken && !this.findParticipantByToken(room, legacyToken)) {
        return new Response("Unauthorized", { status: 401 });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ memberId: null, at: Date.now() });

      if (legacyToken) {
        await this.authenticateSocket(server, legacyToken, true);
      } else {
        await this.scheduleNextAlarm(room); // closes the socket if it never authenticates
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  async authenticateSocket(ws, token, legacy = false) {
    const room = await this.loadRoom();
    if (!room) {
      this.sendJson(ws, { type: "auth_fail", reason: "room_not_found" });
      try { ws.close(4404, "Room not found"); } catch (_) {}
      return false;
    }
    const actor = this.findParticipantByToken(room, token);
    if (!actor) {
      this.sendJson(ws, { type: "auth_fail", reason: "unauthorized" });
      try { ws.close(4401, "Unauthorized"); } catch (_) {}
      return false;
    }
    ws.serializeAttachment(legacy ? { memberId: actor.memberId, at: Date.now(), legacy: true } : { memberId: actor.memberId, at: Date.now() });
    actor.lastSeenAt = Date.now();
    if (actor.memberId === room.hostMemberId) room.hostOfflineSince = 0;
    await this.saveRoom({ meta: true });
    await this.scheduleNextAlarm(room);

    this.sendJson(ws, { type: "auth_ok", memberId: actor.memberId });
    this.sendFullState(ws, room, actor.memberId);
    this.broadcastState(room, {}, { lines: false, ann: false, excludeWs: ws }); // presence update for the others
    return true;
  }

  async handleSocketDisconnect(ws) {
    this.wsRates.delete(ws);
    let att = null;
    try { att = ws.deserializeAttachment(); } catch (_) {}
    const room = await this.loadRoom();
    if (!room) return;
    // The closing socket may still be listed; count only the other sockets (same member may have 2 tabs)
    const onlineSet = new Set(this.socketsInfo().authed.filter(x => x.ws !== ws).map(x => x.att.memberId));
    let dirty = false;
    if (att && att.memberId && room.participants[att.memberId]) {
      room.participants[att.memberId].lastSeenAt = Date.now();
      dirty = true;
    }
    if (!onlineSet.has(room.hostMemberId) && !room.hostOfflineSince) {
      room.hostOfflineSince = Date.now();
      dirty = true;
    }
    if (dirty) {
      try { await this.saveRoom({ meta: true }); } catch (_) { this.room = null; }
    }
    if (this.room) { try { await this.scheduleNextAlarm(room, ws); } catch (_) {} } // hide the name after the grace time
    if (this.room) this.broadcastState(room, {}, { lines: false, ann: false, excludeWs: ws });
  }

  async webSocketClose(ws) {
    await this.handleSocketDisconnect(ws);
  }

  async webSocketError(ws) {
    try { ws.close(); } catch (_) {}
    await this.handleSocketDisconnect(ws);
  }

  async webSocketMessage(ws, rawMessage) {
    const rawStr = typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage);
    if (rawStr.length > MAX_WS_MSG_BYTES) {
      this.sendJson(ws, { type: "error", message: "ข้อความมีขนาดใหญ่เกินกำหนด" });
      return;
    }

    let msg;
    try { msg = JSON.parse(rawStr); }
    catch (_) { return; }
    if (!msg || typeof msg !== "object") return;

    // Fast ping for clock offset calibration
    if (msg.type === "ping") {
      this.sendJson(ws, { type: "pong", clientTime: Number(msg.clientTime) || 0, serverNow: Date.now() });
      return;
    }

    const isEphemeral = msg.type === "ephemeral";
    if (!this.checkWsRate(ws, isEphemeral)) {
      if (!isEphemeral) this.sendJson(ws, { type: "error", message: "ส่งคำสั่งถี่เกินไป กรุณารอสักครู่" });
      return;
    }

    const att = ws.deserializeAttachment() || {};
    // L3: authentication as the first message
    if (!att.memberId) {
      if (msg.type === "auth") {
        await this.authenticateSocket(ws, String(msg.token || "").slice(0, 80));
      } else {
        try { ws.close(4401, "Unauthorized"); } catch (_) {}
      }
      return;
    }
    if (msg.type === "auth") return; // already authenticated

    if (isEphemeral && rawStr.length > MAX_WS_EPHEMERAL_BYTES) return;
    if (!isEphemeral && msg.type !== "load_txt" && rawStr.length > MAX_WS_CMD_BYTES) {
      this.sendJson(ws, { type: "error", message: "ข้อความมีขนาดใหญ่เกินกำหนด" });
      return;
    }

    try {
      await this.handleCommand(ws, att, msg);
    } catch (err) {
      // M2: storage failure or unexpected error — drop the in-memory copy so it is reloaded from storage
      this.room = null;
      this.sendJson(ws, { type: "error", message: "บันทึกข้อมูลไม่สำเร็จ ระบบโหลดสถานะห้องล่าสุดให้แล้ว" });
      try {
        const fresh = await this.loadRoom();
        if (fresh) this.sendFullState(ws, fresh, att.memberId, { lastEvent: "resync" });
      } catch (_) {}
    }
  }

  async handleCommand(ws, att, msg) {
    const room = await this.loadRoom();
    if (!room) {
      this.sendJson(ws, { type: "error", message: "ไม่พบข้อมูลห้อง" });
      return;
    }
    const actor = room.participants[att.memberId];
    if (!actor) {
      this.sendJson(ws, { type: "error", message: "คุณไม่ได้อยู่ในห้องนี้แล้ว" });
      try { ws.close(4000, "Removed"); } catch (_) {}
      return;
    }

    // 1) Ephemeral channel (laser, live stroke, multi-capture hop) — no storage writes
    if (msg.type === "ephemeral") {
      const kind = String(msg.kind || "");
      if ((kind === "laser" || kind === "stroke") && !this.isPrivileged(actor)) return;
      if (kind === "hop" && !this.canActorMoveNow(room, actor)) return; // M6
      const clean = sanitizeEphemeral(kind, msg.data);
      if (!clean.ok) return;
      this.broadcast({ type: "ephemeral", kind, by: actor.memberId, data: clean.data }, ws);
      return;
    }

    const sendErr = (message) => this.sendJson(ws, { type: "error", message, version: room.version });
    const now = Date.now();

    // v5.17.1: pressing "back to hub" leaves the room for good: the name is removed at once and the
    // seat is freed. The Host stays (so the room keeps its owner), and so does a player in a live match
    // (they can still come back to finish). A second tab of the same person keeps the membership.
    if (msg.type === "leave") {
      const otherTab = this.socketsInfo().authed.some(x => x.ws !== ws && x.att.memberId === actor.memberId);
      const keep = otherTab || actor.memberId === room.hostMemberId || (!!actor.seat && this.isMatchLive(room));
      this.sendJson(ws, { type: "left", removed: !keep });
      try { ws.close(1000, "Left"); } catch (_) {}
      if (keep) {
        actor.lastSeenAt = now;
        await this.saveRoom({ meta: true });
      } else {
        if (actor.seat && room.seats[actor.seat] === actor.memberId) room.seats[actor.seat] = null;
        delete room.participants[actor.memberId];
        room.version += 1;
        await this.saveRoom({ meta: true });
      }
      await this.scheduleNextAlarm(room, ws);
      this.broadcastState(room, {}, { lines: false, ann: false, excludeWs: ws });
      return;
    }

    // Full state on request (client detected a missing lines/annotations update)
    if (msg.type === "resync") {
      this.sendFullState(ws, room, actor.memberId, { lastEvent: "resync" });
      return;
    }

    // 2) Move submission (Live or Coach Explore)
    if (msg.type === "move") {
      const mutationId = String(msg.mutationId || "").slice(0, 80);
      // H4: on rejection send the authoritative state back so the client rolls back its optimistic move
      const reject = (message) => {
        this.sendJson(ws, { type: "error", message, version: room.version, mutationId, rejected: true });
        this.sendFullState(ws, room, actor.memberId, { lastEvent: "rejected", mutationId });
      };
      if (mutationId && room.recentMutationIds.includes(mutationId)) {
        // Duplicate (resent after reconnect, H5): confirm with the current state
        this.sendJson(ws, { type: "ack", mutationId, version: room.version });
        this.sendFullState(ws, room, actor.memberId, { lastEvent: "ack", mutationId });
        return;
      }
      const path = Array.isArray(msg.path) ? msg.path : null;

      const inCoach = !!msg.inCoachMode;
      if (inCoach) {
        if (!room.coachMode.active) return reject("ไม่ได้อยู่ในโหมดสอน");
        if (!this.isPrivileged(actor)) return reject("เฉพาะ Host/Coach เท่านั้นที่เดินในโหมดสอนได้");
        const lineId = Core.hasLine(room.lines, room.coachMode.lineId) ? room.coachMode.lineId
          : (Core.hasLine(room.lines, room.activeLineId) ? room.activeLineId : "main");
        const ptr = Number.isInteger(room.coachMode.pointer) ? room.coachMode.pointer : room.pointer;
        const targetLine = room.lines[lineId];
        if (targetLine.moves.length >= MAX_MOVES_PER_LINE && ptr >= targetLine.moves.length - 1) {
          return reject("จำนวนตาเดินในสายนี้ครบตามขีดจำกัดแล้ว");
        }
        if (ptr < targetLine.moves.length - 1 && Object.keys(room.lines).length >= MAX_LINES) {
          return reject(`สร้างแนวเดินย่อยได้สูงสุด ${MAX_LINES} สายต่อห้อง`);
        }
        const res = Core.applyMoveToLines(room.lines, lineId, ptr, path);
        if (!res.ok) return reject(res.message);
        room.coachMode.lineId = res.lineId;
        room.coachMode.pointer = res.pointer;
        room.version += 1;
        room.linesRev = (room.linesRev || 1) + 1;
        if (mutationId) room.recentMutationIds = [...room.recentMutationIds.slice(-63), mutationId];
        await this.saveRoom({ meta: true, lineIds: [res.lineId] });
        await this.scheduleNextAlarm(room);
        this.broadcastState(room, { lastEvent: "coach_move", mutationId, movePath: path }, { lines: true, ann: false });
        return;
      }

      // Live Mode Move
      if (room.coachMode.active) return reject("กำลังอยู่ในโหมดสอน กรุณากลับสู่เกมจริงก่อนเดิน");
      if (!room.sessionStarted) return reject("ยังไม่ได้เริ่มการแข่งขัน");
      if (room.status === "finished") return reject("เกมจบแล้ว กรุณาเริ่มเกมใหม่");
      if (this.syncClockBeforeChange(room, now)) {
        room.version += 1;
        await this.saveRoom({ meta: true });
        await this.scheduleNextAlarm(room);
        this.broadcastState(room, { lastEvent: "clock_expired", result: room.result, mutationId }, { lines: false, ann: false });
        return;
      }

      if (!this.canActorMoveNow(room, actor)) return reject("ยังไม่ถึงตาของคุณ หรือคุณไม่มีสิทธิ์เดินฝ่ายนี้");

      const liveLineId = Core.hasLine(room.lines, room.activeLineId) ? room.activeLineId : "main";
      const liveLine = room.lines[liveLineId];
      if (liveLine.moves.length >= MAX_MOVES_PER_LINE && room.pointer >= liveLine.moves.length - 1) {
        return reject("จำนวนตาเดินในเกมนี้ครบตามขีดจำกัดแล้ว");
      }
      if (room.pointer < liveLine.moves.length - 1 && Object.keys(room.lines).length >= MAX_LINES) {
        return reject(`สร้างแนวเดินย่อยได้สูงสุด ${MAX_LINES} สายต่อห้อง`);
      }

      const res = Core.applyMoveToLines(room.lines, liveLineId, room.pointer, path);
      if (!res.ok) return reject(res.message);

      if (room.clock.type === "perMove") {
        room.clock.redMs = room.clock.baseSec * 1000;
        room.clock.blackMs = room.clock.baseSec * 1000;
        room.clock.runningSince = now;
      } else if (room.clock.type === "total") {
        const prevKey = room.turn === "red" ? "redMs" : "blackMs";
        room.clock[prevKey] += room.clock.incSec * 1000;
        room.clock.runningSince = now;
      }

      room.activeLineId = res.lineId;
      room.pointer = res.pointer;
      room.board = res.board;
      room.turn = res.turn;
      room.lastMove = res.lastMove;
      room.decision = { offer: null };

      // Authoritative Outcome Check (Win > Repetition > 32 Ply)
      const chrono = Core.chronologyMoves(room.lines, room.activeLineId, room.pointer);
      const outcome = Core.rulesOutcome(room.board, room.turn, chrono);
      if (outcome.done) {
        room.status = "finished";
        room.result = outcome.result;
        room.clock.paused = true;
        room.clock.runningSince = 0;
      }

      room.version += 1;
      room.linesRev = (room.linesRev || 1) + 1;
      if (mutationId) room.recentMutationIds = [...room.recentMutationIds.slice(-63), mutationId];
      await this.saveRoom({ meta: true, lineIds: [res.lineId] });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, { lastEvent: "move", mutationId, movePath: path }, { lines: true, ann: false });
      return;
    }

    // 3) Toggle Coach / Explore Mode
    if (msg.type === "toggle_coach") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
      if (this.isMatchLive(room)) return sendErr("ไม่อนุญาตเปิดโหมดสอนระหว่างการแข่งขัน");
      const active = !!msg.active;
      // v5.12.3: the review board exists only in match rooms; practice rooms rewind the real game
      if (active && room.mode !== "match") return sendErr("ห้องฝึกไม่มีโหมดสอนแล้ว กดย้อนตาแล้วเดินต่อได้เลย หรือกดปุ่ม ✎ วาด เพื่ออธิบาย");
      if (active) {
        this.syncClockBeforeChange(room, now);
        room.clock.paused = true;
        room.clock.runningSince = 0;
        room.coachMode = {
          active: true,
          presenterId: actor.memberId,
          lineId: room.activeLineId,
          pointer: room.pointer
        };
      } else {
        // v5.8: "เล่นต่อจากตรงนี้" — the real game continues from the position the teacher is showing
        if (msg.playFromHere && room.mode !== "match") {
          room.coachMode.active = false;
          this.setLivePosition(room, room.coachMode.lineId, room.coachMode.pointer, now);
        }
        room.coachMode = { active: false, presenterId: null, lineId: room.activeLineId, pointer: room.pointer };
        if (room.clock.type !== "none" && room.sessionStarted && room.status === "playing") {
          room.clock.paused = false;
          room.clock.runningSince = now;
        }
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, {}, { lines: false, ann: false });
      return;
    }

    // 4a) v5.8: jump the real game to any earlier position (practice only, Host/Coach).
    // The next move from there opens a new variation automatically; the old line stays in the tree.
    if (msg.type === "seek") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะครูย้อนเกมได้");
      if (room.mode === "match") return sendErr("โหมดจำลองการแข่งขันไม่อนุญาตให้ย้อนตา");
      if (room.coachMode.active) return sendErr("กำลังอยู่ในโหมดสอน");
      this.setLivePosition(room, msg.lineId, msg.pointer, now);
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, navEcho(msg, actor), { lines: false, ann: false });
      return;
    }

    // 4) Navigate Timeline in Coach Mode
    if (msg.type === "coach_navigate") {
      if (!this.isPrivileged(actor) || !room.coachMode.active) return;
      const lineId = Core.hasLine(room.lines, msg.lineId) ? msg.lineId : "main";
      const line = room.lines[lineId];
      const p = Number(msg.pointer);
      const ptr = Number.isFinite(p) ? Math.max(-1, Math.min(line.moves.length - 1, Math.floor(p))) : -1;
      room.coachMode.lineId = lineId;
      room.coachMode.pointer = ptr;
      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room, navEcho(msg, actor), { lines: false, ann: false });
      return;
    }

    // 5) Undo / Redo (Practice mode, Host/Coach)
    if (msg.type === "undo" || msg.type === "redo") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
      if (room.mode === "match") return sendErr("โหมดจำลองการแข่งขันไม่อนุญาตให้ย้อนตา");
      const delta = msg.type === "undo" ? -1 : 1;
      if (room.coachMode.active) {
        const line = Core.hasLine(room.lines, room.coachMode.lineId) ? room.lines[room.coachMode.lineId] : room.lines.main;
        room.coachMode.lineId = line.id;
        room.coachMode.pointer = Math.max(-1, Math.min(line.moves.length - 1, room.coachMode.pointer + delta));
      } else {
        const line = Core.hasLine(room.lines, room.activeLineId) ? room.lines[room.activeLineId] : room.lines.main;
        const nextPtr = Math.max(-1, Math.min(line.moves.length - 1, room.pointer + delta));
        const st = stateAt(line, nextPtr);
        room.activeLineId = line.id;
        room.pointer = nextPtr;
        room.board = st.board;
        room.turn = st.turn;
        room.lastMove = st.lastMove;
        room.status = "playing";
        room.result = "";
        room.decision = { offer: null };
        this.resumeClock(room, now, true); // L7: clock runs again after undo from a finished game
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, {}, { lines: false, ann: false });
      return;
    }

    // 6) Annotations & Move Comment/Badge
    if (msg.type === "annotations_update") {
      if (!this.isPrivileged(actor)) return;
      const key = Core.safeAnnKey(msg.nodeKey || "main@-1");
      if (!key || !Core.hasLine(room.lines, key.split("@")[0])) return sendErr("ตำแหน่งที่วาดไม่ถูกต้อง");
      room.annotationSets = room.annotationSets || {};
      const cleaned = Core.sanitizeAnnotations(msg.items, MAX_ANN_ITEMS);
      const deleteKeys = [];
      if (cleaned.length) {
        if (!room.annotationSets[key] && Object.keys(room.annotationSets).length >= MAX_ANN_NODES) {
          const oldestKey = Object.keys(room.annotationSets)[0];
          delete room.annotationSets[oldestKey];
          deleteKeys.push("ann:" + oldestKey);
        }
        room.annotationSets[key] = cleaned;
      } else {
        delete room.annotationSets[key];
      }
      room.version += 1;
      room.annRev = (room.annRev || 1) + 1;
      await this.saveRoom({ meta: true, annKeys: [key], deleteKeys });
      this.broadcastState(room, {}, { lines: false, ann: true });
      return;
    }

    if (msg.type === "move_meta") {
      if (!this.isPrivileged(actor)) return;
      const lineId = String(msg.lineId || "main");
      const line = Core.hasLine(room.lines, lineId) ? room.lines[lineId] : null;
      const ptr = Number(msg.pointer);
      if (line && Number.isInteger(ptr) && line.moves[ptr]) {
        if (msg.comment !== undefined) line.moves[ptr].comment = String(msg.comment || "").replace(/[\r\n]+/g, " ").slice(0, 300);
        if (msg.badge !== undefined) line.moves[ptr].badge = BADGES.includes(msg.badge) ? msg.badge : "";
        room.version += 1;
        room.linesRev = (room.linesRev || 1) + 1;
        await this.saveRoom({ meta: true, lineIds: [lineId] });
        this.broadcastState(room, {}, { lines: true, ann: false });
      }
      return;
    }

    // 7) Game Decisions (Offer Draw / Accept / Decline / Withdraw / Resign)
    if (msg.type === "decision") {
      const kind = String(msg.kind || "");
      if (room.status !== "playing" || !room.sessionStarted) return sendErr("ใช้ได้เฉพาะระหว่างเกมที่กำลังเล่น");
      const actorSeat = actor.seat || (this.isPrivileged(actor) && room.mode === "practice" ? room.turn : null);
      if (!actorSeat) return sendErr("เฉพาะผู้เล่นฝ่าย A/B เท่านั้น");
      const offer = room.decision?.offer || null;

      if (kind === "offer-draw") {
        if (offer) return sendErr("มีคำขอเสมอค้างอยู่แล้ว");
        room.decision = { offer: { byMemberId: actor.memberId, bySeat: actorSeat, byName: actor.name, at: now } };
      } else if (kind === "accept-draw") {
        if (!offer || offer.byMemberId === actor.memberId) return sendErr("ไม่มีคำขอเสมอจากอีกฝ่าย");
        if (room.mode === "match" && offer.bySeat === actorSeat) return sendErr("ต้องให้ผู้เล่นอีกฝ่ายเป็นผู้ตอบรับ");
        room.decision = { offer: null };
        room.status = "finished";
        room.result = "เสมอโดยตกลงกัน";
        room.clock.paused = true;
        room.clock.runningSince = 0;
      } else if (kind === "decline-draw") {
        if (!offer || offer.byMemberId === actor.memberId) return sendErr("ไม่มีคำขอเสมอจากอีกฝ่าย");
        room.decision = { offer: null };
      } else if (kind === "withdraw-draw") {
        if (!offer || offer.byMemberId !== actor.memberId) return sendErr("ไม่มีคำขอเสมอของคุณ");
        room.decision = { offer: null };
      } else if (kind === "resign") {
        // H3: only in practice mode may a Host/Coach record a resignation for either side
        const canPickSide = this.isPrivileged(actor) && room.mode === "practice";
        const resignSide = canPickSide && (msg.side === "red" || msg.side === "black") ? msg.side : actorSeat;
        room.decision = { offer: null };
        room.status = "finished";
        const winSide = resignSide === "red" ? "ฝ่าย B" : "ฝ่าย A";
        room.result = `${winSide} ชนะ (${resignSide === "red" ? "ฝ่าย A" : "ฝ่าย B"} ยอมแพ้)`;
        room.clock.paused = true;
        room.clock.runningSince = 0;
      } else {
        return sendErr("คำสั่งไม่ถูกต้อง");
      }

      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, {}, { lines: false, ann: false });
      return;
    }

    // 8) Reset / Setup Board / Load TXT (server rebuilds the whole tree from move paths)
    if (msg.type === "reset_board" || msg.type === "load_txt") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้นที่ตั้งกระดานใหม่ได้");
      if (this.isMatchLive(room)) return sendErr("ไม่อนุญาตตั้งกระดานใหม่ระหว่างการแข่งขัน"); // H3

      let pos, annSets, title = msg.title, notes = msg.notes;
      if (msg.type === "load_txt") {
        // M1: client sends only the TXT text; the server parses and checks every move itself
        const text = String(msg.text || "");
        if (text.length > MAX_TXT_CHARS) return sendErr("ไฟล์ TXT ใหญ่เกินกำหนด");
        let parsed;
        try { parsed = Core.parseTrainingText(text); }
        catch (e) { return sendErr("นำเข้าไม่สำเร็จ: " + String(e && e.message || e).slice(0, 200)); }
        const lastPtr = parsed.lines.main.moves.length - 1;
        pos = this.buildPosition(parsed.lines, null, null, "main", lastPtr, true);
        annSets = this.sanitizeIncomingAnnotationSets(parsed.annotationSets, pos.idMap, pos.lines);
        title = parsed.title;
        notes = parsed.notes;
      } else {
        pos = this.buildPosition(msg.lines, msg.board, msg.turn, msg.activeLineId, msg.pointer, true);
        annSets = this.sanitizeIncomingAnnotationSets(msg.annotationSets, pos.idMap, pos.lines);
      }

      const oldLineIds = Object.keys(room.lines || {});
      const oldAnnKeys = Object.keys(room.annotationSets || {});
      const deleteKeys = [
        ...oldLineIds.filter(id => !Core.hasLine(pos.lines, id)).map(id => "line:" + id),
        ...oldAnnKeys.filter(k => !annSets[k]).map(k => "ann:" + k)
      ];

      room.lines = pos.lines;
      room.activeLineId = pos.activeLineId;
      room.pointer = pos.pointer;
      room.board = pos.board;
      room.turn = pos.turn;
      room.lastMove = pos.lastMove;
      room.status = "playing";
      room.result = "";
      room.decision = { offer: null };
      room.coachMode = { active: false, presenterId: null, lineId: pos.activeLineId, pointer: pos.pointer };
      room.annotationSets = annSets;
      if (title) room.title = String(title).slice(0, 120);
      if (notes !== undefined) room.notes = String(notes || "").slice(0, 4000);
      if (room.mode === "match") {
        // A new match game needs both players to press "ready" again
        room.sessionStarted = false;
        for (const p of Object.values(room.participants)) p.ready = false;
      }
      if (room.clock.type !== "none") {
        room.clock.redMs = room.clock.baseSec * 1000;
        room.clock.blackMs = room.clock.baseSec * 1000;
        room.clock.paused = !room.sessionStarted;
        room.clock.runningSince = room.sessionStarted ? now : 0;
      }
      room.version += 1;
      room.linesRev = (room.linesRev || 1) + 1;
      room.annRev = (room.annRev || 1) + 1;
      await this.saveRoom({ all: true, deleteKeys });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, { lastEvent: msg.type === "load_txt" ? "txt_loaded" : "reset" }, { lines: true, ann: true });
      return;
    }

    // 8.5) Rename Player / Member
    if (msg.type === "rename") {
      const newName = this.cleanName(msg.name, "");
      if (!newName) return sendErr("กรุณากรอกชื่อผู้เล่น");

      if (msg.seat === "red" || msg.seat === "black") {
        const seatedId = room.seats[msg.seat];
        if (seatedId && room.participants[seatedId]) {
          if (seatedId !== actor.memberId && !this.isPrivileged(actor)) {
            return sendErr("คุณแก้ไขได้เฉพาะชื่อของตัวเองเท่านั้น");
          }
          room.participants[seatedId].name = newName;
          if (room.decision?.offer?.byMemberId === seatedId) room.decision.offer.byName = newName;
        } else {
          if (!this.isPrivileged(actor)) {
            return sendErr("เฉพาะ Host/Coach เท่านั้นที่ตั้งชื่อฝั่งที่ยังว่างได้");
          }
          room.seatLabels = room.seatLabels || { red: "", black: "" };
          room.seatLabels[msg.seat] = newName;
        }
      } else {
        const targetId = typeof msg.targetMemberId === "string" ? msg.targetMemberId : actor.memberId;
        const target = Object.prototype.hasOwnProperty.call(room.participants, targetId) ? room.participants[targetId] : null;
        if (!target) return sendErr("ไม่พบสมาชิก");
        if (targetId !== actor.memberId && !this.isPrivileged(actor)) {
          return sendErr("คุณแก้ไขได้เฉพาะชื่อของตัวเองเท่านั้น");
        }
        target.name = newName;
        if (room.decision?.offer?.byMemberId === targetId) room.decision.offer.byName = newName;
      }

      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room, {}, { lines: false, ann: false });
      return;
    }

    // 9) Room, Seat & Host Transfer Management
    if (msg.type === "seat_action") {
      const act = String(msg.action || "");
      const getMember = (id) => (typeof id === "string" && Object.prototype.hasOwnProperty.call(room.participants, id)) ? room.participants[id] : null;
      if (act === "ready") {
        if (!actor.seat) return sendErr("ผู้ชมไม่ต้องกดพร้อม");
        if (room.sessionStarted && room.mode === "match") return sendErr("การแข่งขันเริ่มแล้ว");
        actor.ready = !actor.ready;
      } else if (act === "start_match") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่เริ่มการแข่งขันได้");
        if (room.mode === "match") {
          // L8: need two seated players who both pressed ready
          const red = getMember(room.seats.red), black = getMember(room.seats.black);
          if (!red || !black) return sendErr("ต้องมีผู้เล่นครบทั้งฝ่าย A และฝ่าย B ก่อนเริ่ม");
          if (!red.ready || !black.ready) return sendErr("ผู้เล่นทั้งสองฝ่ายต้องกดพร้อมก่อนเริ่ม");
        }
        room.sessionStarted = true;
        room.status = "playing";
        room.result = "";
        if (room.clock.type !== "none") {
          room.clock.redMs = room.clock.baseSec * 1000;
          room.clock.blackMs = room.clock.baseSec * 1000;
          room.clock.paused = false;
          room.clock.runningSince = now;
        }
      } else if (act === "set_meet") {
        if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
        const meet = String(msg.meetUrl || "").trim().slice(0, 300);
        if (meet && !/^https:\/\//i.test(meet)) return sendErr("ลิงก์ต้องขึ้นต้นด้วย https://");
        room.meetUrl = meet;
      } else if (act === "set_palette") {
        // v5.7.1: one set of piece colours per room, so "ฝ่ายแดงเดิน" means the same on every screen
        if (!this.isPrivileged(actor)) return sendErr("ครูเป็นผู้เลือกสีตัวหมากของห้องนี้");
        const pal = cleanPalette(msg.palette);
        if (!pal) return sendErr("ไม่รู้จักชุดสีนี้");
        if (pal === (cleanPalette(room.palette) || "neo")) return;
        room.palette = pal;
      } else if (act === "set_clock") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่ตั้งเวลาได้");
        if (this.isMatchLive(room)) return sendErr("ไม่อนุญาตเปลี่ยนเวลาระหว่างการแข่งขัน"); // H3
        room.clock = this.defaultClock(msg.clock || {});
        if (room.clock.type !== "none" && room.sessionStarted && room.status === "playing" && !room.coachMode.active) {
          room.clock.paused = false;
          room.clock.runningSince = now;
        }
      } else if (act === "set_policy") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        room.joinPolicy = msg.policy === "observer-only" ? "observer-only" : "choose";
      } else if (act === "swap_seats") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        if (this.isMatchLive(room)) return sendErr("ไม่อนุญาตสลับฝ่ายระหว่างการแข่งขัน"); // H3
        const rId = room.seats.red, bId = room.seats.black;
        room.seats.red = bId || null;
        room.seats.black = rId || null;
        if (room.seats.red && room.participants[room.seats.red]) room.participants[room.seats.red].seat = "red";
        if (room.seats.black && room.participants[room.seats.black]) room.participants[room.seats.black].seat = "black";
        if (room.seatLabels) {
          const tmpLbl = room.seatLabels.red || "";
          room.seatLabels.red = room.seatLabels.black || "";
          room.seatLabels.black = tmpLbl;
        }
      } else if (act === "assign_seat") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        if (this.isMatchLive(room)) return sendErr("ไม่อนุญาตย้ายที่นั่งระหว่างการแข่งขัน"); // H3
        const target = getMember(msg.targetMemberId);
        if (!target) return sendErr("ไม่พบสมาชิก");
        const seat = msg.seat === "red" || msg.seat === "black" ? msg.seat : null;
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        if (seat && room.seats[seat] && room.seats[seat] !== target.memberId) {
          const prev = room.participants[room.seats[seat]];
          if (prev) {
            prev.seat = null;
            prev.ready = false;
            if (prev.role === "player") prev.role = "observer";
          }
        }
        target.seat = seat;
        target.ready = room.mode !== "match";
        if (seat) {
          room.seats[seat] = target.memberId;
          if (target.role === "observer") target.role = "player";
        } else if (target.role === "player") {
          target.role = "observer";
        }
      } else if (act === "set_role") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        const target = getMember(msg.targetMemberId);
        if (!target || target.memberId === room.hostMemberId) return sendErr("ไม่สามารถเปลี่ยน Role ของ Host ได้");
        if (this.isMatchLive(room) && target.seat) return sendErr("ไม่อนุญาตเปลี่ยนผู้เล่นระหว่างการแข่งขัน");
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        target.seat = null;
        target.role = msg.role === "coach" ? "coach" : "observer";
      } else if (act === "transfer_host") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่โอนสิทธิ์ Host ได้");
        const target = getMember(msg.targetMemberId);
        if (!target || target.memberId === actor.memberId) return sendErr("ไม่พบสมาชิกปลายทาง");
        actor.role = "coach"; // Previous host retains coaching rights
        target.role = "host";
        room.hostMemberId = target.memberId;
        room.hostOfflineSince = this.getOnlineMemberIds().has(target.memberId) ? 0 : now;
      } else if (act === "claim_host") {
        if (actor.memberId === room.hostMemberId) return sendErr("คุณเป็น Host อยู่แล้ว");
        const onlineSet = this.getOnlineMemberIds();
        if (onlineSet.has(room.hostMemberId)) return sendErr("Host ยังออนไลน์อยู่ในห้อง");
        // L1: a Host who never connected counts as offline since the room was created
        const offlineSince = room.hostOfflineSince || room.createdAt || 0;
        if (now - offlineSince < HOST_OFFLINE_CLAIM_MS) {
          const waitSec = Math.ceil((HOST_OFFLINE_CLAIM_MS - (now - offlineSince)) / 1000);
          return sendErr(`รอ Host กลับมาอีก ${Math.max(1, waitSec)} วินาทีก่อนรับช่วงสิทธิ์`);
        }
        const onlineCoaches = Object.values(room.participants).filter(p => p.role === "coach" && onlineSet.has(p.memberId));
        if (onlineCoaches.length > 0 && actor.role !== "coach") {
          return sendErr("มี Coach ออนไลน์อยู่ในห้อง ให้ Coach รับช่วงสิทธิ์ Host ก่อน");
        }
        if (actor.role === "observer" && !actor.seat) {
          return sendErr("เฉพาะ Coach หรือผู้เล่นในห้องเท่านั้นที่รับช่วงสิทธิ์ Host ได้");
        }
        const prevHost = room.participants[room.hostMemberId];
        if (prevHost) prevHost.role = "coach";
        actor.role = "host";
        room.hostMemberId = actor.memberId;
        room.hostOfflineSince = 0;
      } else if (act === "remove_member") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        const target = getMember(msg.targetMemberId);
        if (!target || target.memberId === room.hostMemberId) return sendErr("ไม่สามารถนำ Host ออกได้");
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        delete room.participants[target.memberId];
        for (const { ws: sock, att: a } of this.socketsInfo().authed) {
          if (a.memberId === target.memberId) { try { sock.close(4000, "Removed"); } catch (_) {} }
        }
      } else {
        return sendErr("คำสั่งไม่ถูกต้อง");
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, {}, { lines: false, ann: false });
      return;
    }
  }
}
