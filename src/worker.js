// ============================================================================
// NAKORN TRANG MAHOS TRAINING ONLINE — Cloudflare Worker + Durable Object v5.4.0
// Phase 2.5 Hardening:
//  - Split DO SQLite storage keys (meta / line:* / ann:*) to prevent 128 KB key limit
//  - Seamless migration from legacy single "room" key
//  - Auto-cleanup TTL (72 hours of inactivity) coordinated with server clock alarms
//  - Anti-spam & rate limiting (IP room creation, WS size & rate limits, room caps)
//  - Host Transfer (transfer_host) + Offline Host Takeover (claim_host after 30s)
// ============================================================================
import { DurableObject } from "cloudflare:workers";
import * as Core from "../public/mahos-core.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Security, Anti-Spam & Storage Guardrails
const ROOM_TTL_MS = 72 * 60 * 60 * 1000;      // Auto-delete idle rooms after 72h
const HOST_OFFLINE_CLAIM_MS = 30 * 1000;      // Allow claim_host if Host offline >= 30s
const MAX_WS_MSG_BYTES = 32 * 1024;           // 32 KB max per WebSocket message
const MAX_PARTICIPANTS = 60;                  // Max members per room
const MAX_LINES = 40;                         // Max Move Tree variations per room
const MAX_MOVES_PER_LINE = 300;               // Max plies per line
const MAX_ANN_NODES = 60;                     // Max annotated board positions per room
const MAX_ANN_ITEMS = 120;                    // Max shapes per board position
const WS_RATE_WINDOW_MS = 5000;
const WS_MAX_DURABLE_PER_WIN = 30;
const WS_MAX_EPHEMERAL_PER_WIN = 200;

// Lightweight per-isolate IP rate limiter for POST /api/rooms
const CREATE_LIMIT_WINDOW_MS = 60 * 1000;
const CREATE_LIMIT_MAX = 15;
const ipCreateBuckets = new Map();

function checkCreateRateLimit(request) {
  const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local";
  const now = Date.now();
  let bucket = ipCreateBuckets.get(ip);
  if (!bucket || now - bucket.start >= CREATE_LIMIT_WINDOW_MS) {
    bucket = { start: now, count: 0 };
  }
  bucket.count += 1;
  ipCreateBuckets.set(ip, bucket);
  if (ipCreateBuckets.size > 500) {
    for (const [k, v] of ipCreateBuckets.entries()) {
      if (now - v.start >= CREATE_LIMIT_WINDOW_MS) ipCreateBuckets.delete(k);
    }
  }
  return bucket.count <= CREATE_LIMIT_MAX;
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
  async fetch(request, env) {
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

    // Create a new room
    if (path === "/api/rooms" && request.method === "POST") {
      if (!checkCreateRateLimit(request)) {
        return jsonResponse({ ok: false, message: "สร้างห้องถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" }, 429);
      }
      const cl = Number(request.headers.get("content-length") || 0);
      if (cl > 256 * 1024) {
        return jsonResponse({ ok: false, message: "ขนาดข้อมูลใหญ่เกินกำหนด" }, 413);
      }
      let body = {};
      try { body = await request.json(); } catch (_) {}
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
        return stub.fetch(new Request("https://room.internal/join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: await request.text()
        }));
      }
      if (!roomMatch[2] && request.method === "GET") {
        return stub.fetch(new Request("https://room.internal/lobby"));
      }
    }

    // WebSocket upgrade: /ws/:code?token=...
    const wsMatch = path.match(/^\/ws\/([A-Za-z0-9-]+)$/);
    if (wsMatch) {
      const code = normalizeCode(wsMatch[1]);
      const id = env.MAHOS_ROOM.idFromName(code);
      const stub = env.MAHOS_ROOM.get(id);
      const wsUrl = new URL("https://room.internal/ws");
      wsUrl.search = url.search;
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

export class MahosRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.wsRates = new Map();
  }

  // ---------------- SPLIT STORAGE LAYER (Prevents 128 KB per-key limit) ----------------
  async loadRoom() {
    if (this.room) return this.room;

    // 1) Try new split-key schema ("meta", "line:*", "ann:*")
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
        lastActivityAt: meta.lastActivityAt || meta.updatedAt || Date.now()
      };
      delete this.room.lineIds;
      delete this.room.annKeys;
      return this.room;
    }

    // 2) Seamless fallback & auto-migration from legacy v5.3 single "room" key
    const legacy = await this.ctx.storage.get("room");
    if (legacy && typeof legacy === "object") {
      this.room = {
        ...legacy,
        seatLabels: legacy.seatLabels || { red: "", black: "" },
        hostOfflineSince: legacy.hostOfflineSince || 0,
        lastActivityAt: legacy.lastActivityAt || legacy.updatedAt || Date.now()
      };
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

    const writes = {};
    if (dirty.all || dirty.meta) {
      const { lines, annotationSets, ...metaRest } = this.room;
      writes["meta"] = { ...metaRest, lineIds, annKeys };
    }

    if (dirty.all) {
      for (const id of lineIds) writes["line:" + id] = this.room.lines[id];
      for (const k of annKeys) writes["ann:" + k] = this.room.annotationSets[k];
    } else {
      if (Array.isArray(dirty.lineIds)) {
        for (const id of dirty.lineIds) {
          if (this.room.lines[id]) writes["line:" + id] = this.room.lines[id];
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

  async scheduleNextAlarm(room) {
    const now = Date.now();
    const ttlDeadline = (room.lastActivityAt || room.updatedAt || now) + ROOM_TTL_MS;
    let nextAt = ttlDeadline;

    if (this.isClockActive(room) && room.clock.runningSince) {
      const rem = room.turn === "red" ? room.clock.redMs : room.clock.blackMs;
      if (rem > 0) {
        const clockDeadline = now + rem + 150;
        nextAt = Math.min(nextAt, clockDeadline);
      }
    }
    await this.ctx.storage.setAlarm(Math.max(now + 1000, nextAt));
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;
    const now = Date.now();

    // 1) Check game clock expiry
    const expired = this.syncClockBeforeChange(room, now);
    if (expired) {
      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room, { lastEvent: "clock_expired", result: room.result });
      await this.scheduleNextAlarm(room);
      return;
    }

    // 2) Check 72-hour idle TTL cleanup (only if no active sockets connected)
    const lastActive = room.lastActivityAt || room.updatedAt || 0;
    const activeSockets = this.ctx.getWebSockets().length;
    if (activeSockets === 0 && now >= lastActive + ROOM_TTL_MS) {
      await this.ctx.storage.deleteAll();
      this.room = null;
      this.wsRates.clear();
      return;
    }

    // 3) Otherwise reschedule next deadline
    await this.scheduleNextAlarm(room);
  }

  // ---------------- HELPERS, PRESENCE & RATE LIMITING ----------------
  cleanName(v, fallback = "ผู้เล่น") {
    return String(v || "").trim().slice(0, 40) || fallback;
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

  getOnlineMemberIds() {
    const set = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const att = ws.deserializeAttachment();
        if (att && att.memberId) set.add(att.memberId);
      } catch (_) {}
    }
    return set;
  }

  findParticipantByToken(room, token) {
    if (!room || !token) return null;
    for (const p of Object.values(room.participants)) {
      if (p.token === token) return p;
    }
    return null;
  }

  isPrivileged(p) {
    return !!p && (p.role === "host" || p.role === "coach");
  }

  publicRoom(room, viewerMemberId = null) {
    const onlineSet = this.getOnlineMemberIds();
    const hostOnline = onlineSet.has(room.hostMemberId);
    const participants = Object.values(room.participants).map(p => ({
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

    const meRaw = viewerMemberId ? room.participants[viewerMemberId] : null;
    const me = meRaw ? {
      memberId: meRaw.memberId,
      name: meRaw.name,
      role: meRaw.role,
      seat: meRaw.seat || null,
      ready: !!meRaw.ready,
      isHost: meRaw.memberId === room.hostMemberId
    } : null;

    return {
      code: room.code,
      version: room.version,
      serverNow: Date.now(),
      mode: room.mode,
      goal: room.goal,
      title: room.title,
      notes: room.notes,
      meetUrl: room.meetUrl || "",
      joinPolicy: room.joinPolicy,
      sessionStarted: !!room.sessionStarted,
      board: room.board,
      turn: room.turn,
      lines: room.lines,
      activeLineId: room.activeLineId,
      pointer: room.pointer,
      lastMove: room.lastMove,
      status: room.status,
      result: room.result,
      annotationSets: room.annotationSets || {},
      coachMode: room.coachMode,
      decision: room.decision,
      clock: room.clock,
      seats: { red: seatPack(room.seats.red), black: seatPack(room.seats.black) },
      seatLabels: room.seatLabels || { red: "", black: "" },
      hostOnline,
      hostOfflineSince: hostOnline ? 0 : (room.hostOfflineSince || 0),
      participants,
      observerCount: participants.filter(p => !p.seat && p.role === "observer").length,
      memberCount: participants.length,
      me
    };
  }

  broadcast(payloadObj, excludeWs = null) {
    const raw = JSON.stringify(payloadObj);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      try { ws.send(raw); } catch (_) {}
    }
  }

  broadcastState(room, extra = {}) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const att = ws.deserializeAttachment() || {};
        ws.send(JSON.stringify({
          type: "state",
          room: this.publicRoom(room, att.memberId),
          ...extra
        }));
      } catch (_) {}
    }
  }

  sanitizeIncomingLines(rawLines, fallbackBoard, fallbackTurn) {
    if (!rawLines || typeof rawLines !== "object" || !rawLines.main) {
      return { main: Core.newLine("main", "แนวหลัก", fallbackBoard, fallbackTurn) };
    }
    const clean = {};
    let count = 0;
    for (const [id, line] of Object.entries(rawLines)) {
      if (count >= MAX_LINES && id !== "main") break;
      if (!line || typeof line !== "object") continue;
      const safeId = id === "main" ? "main" : String(id).slice(0, 40);
      clean[safeId] = {
        id: safeId,
        name: String(line.name || safeId).slice(0, 80),
        parentLineId: line.parentLineId ? String(line.parentLineId).slice(0, 40) : null,
        parentPointer: Number.isInteger(line.parentPointer) ? line.parentPointer : -1,
        basePly: Number(line.basePly) || 0,
        baseBoard: Core.cleanBoard(line.baseBoard),
        baseTurn: line.baseTurn === "black" ? "black" : "red",
        moves: Array.isArray(line.moves) ? line.moves.slice(0, MAX_MOVES_PER_LINE) : []
      };
      count++;
    }
    if (!clean.main) clean.main = Core.newLine("main", "แนวหลัก", fallbackBoard, fallbackTurn);
    return clean;
  }

  sanitizeIncomingAnnotationSets(rawSets) {
    const out = {};
    if (!rawSets || typeof rawSets !== "object") return out;
    let count = 0;
    for (const [k, items] of Object.entries(rawSets)) {
      if (count >= MAX_ANN_NODES) break;
      const safeKey = String(k).slice(0, 80);
      const cleaned = Core.sanitizeAnnotations(items, MAX_ANN_ITEMS);
      if (cleaned.length) {
        out[safeKey] = cleaned;
        count++;
      }
    }
    return out;
  }

  // ---------------- HTTP & WEBSOCKET HANDLERS ----------------
  async fetch(request) {
    const url = new URL(request.url);

    // 1. Create room
    if (url.pathname === "/create" && request.method === "POST") {
      const body = await request.json();
      const code = normalizeCode(body.code);
      const now = Date.now();
      const memberId = "M-" + crypto.randomUUID().slice(0, 10);
      const token = crypto.randomUUID();
      const mode = body.mode === "match" ? "match" : "practice";
      const initBoard = Core.validBoard(body.board) ? body.board.slice() : Core.initialBoard();
      const initTurn = body.turn === "black" ? "black" : "red";
      const lines = this.sanitizeIncomingLines(body.lines, initBoard, initTurn);
      const activeLineId = lines[body.activeLineId] ? body.activeLineId : "main";
      const pointer = Number.isInteger(body.pointer)
        ? Math.max(-1, Math.min(lines[activeLineId].moves.length - 1, body.pointer))
        : -1;

      const host = {
        memberId,
        token,
        name: this.cleanName(body.hostName, "ผู้สร้างห้อง"),
        role: "host",
        seat: body.hostSeat === null ? null : "red",
        ready: mode !== "match",
        joinedAt: now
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
        hostMemberId: memberId,
        hostOfflineSince: 0,
        mode,
        goal: String(body.goal || "ฝึกอิสระ").slice(0, 80),
        title: String(body.title || "ห้องฝึกซ้อมออนไลน์").slice(0, 120),
        notes: String(body.notes || "").slice(0, 4000),
        meetUrl: String(body.meetUrl || "").trim().slice(0, 300),
        joinPolicy: "choose",
        sessionStarted,
        board: initBoard,
        turn: initTurn,
        lines,
        activeLineId,
        pointer,
        lastMove: body.lastMove || null,
        status: "playing",
        result: "",
        annotationSets: this.sanitizeIncomingAnnotationSets(body.annotationSets),
        coachMode: { active: false, presenterId: null, lineId: activeLineId, pointer },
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
      const pub = this.publicRoom(room);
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
      if (Object.keys(room.participants).length >= MAX_PARTICIPANTS) {
        return jsonResponse({ ok: false, message: `ห้องเต็มแล้ว (รองรับสูงสุด ${MAX_PARTICIPANTS} คน)` }, 403);
      }

      const body = await request.json();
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
        joinedAt: Date.now()
      };
      if (seat) room.seats[seat] = memberId;
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room);
      return jsonResponse({ ok: true, code: room.code, token, memberId, room: this.publicRoom(room, memberId) });
    }

    // 4. WebSocket upgrade
    if (url.pathname === "/ws") {
      const room = await this.loadRoom();
      if (!room) return new Response("Room not found", { status: 404 });
      const token = url.searchParams.get("token") || "";
      const actor = this.findParticipantByToken(room, token);
      if (!actor) return new Response("Unauthorized", { status: 401 });

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ memberId: actor.memberId, token });

      // Clear hostOfflineSince when Host reconnects
      if (actor.memberId === room.hostMemberId && room.hostOfflineSince) {
        room.hostOfflineSince = 0;
        await this.saveRoom({ meta: true });
      }
      await this.scheduleNextAlarm(room);

      server.send(JSON.stringify({ type: "state", room: this.publicRoom(room, actor.memberId) }));
      this.broadcastState(room);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  async handleSocketDisconnect(ws) {
    this.wsRates.delete(ws);
    const room = await this.loadRoom();
    if (!room) return;
    const onlineSet = this.getOnlineMemberIds();
    if (!onlineSet.has(room.hostMemberId) && !room.hostOfflineSince) {
      room.hostOfflineSince = Date.now();
      await this.saveRoom({ meta: true });
    }
    this.broadcastState(room);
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
      ws.send(JSON.stringify({ type: "error", message: "ข้อความมีขนาดใหญ่เกินกำหนด" }));
      return;
    }

    let msg;
    try { msg = JSON.parse(rawStr); }
    catch (_) { return; }

    // Fast ping for clock offset calibration
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", clientTime: msg.clientTime, serverNow: Date.now() }));
      return;
    }

    const isEphemeral = msg.type === "ephemeral";
    if (!this.checkWsRate(ws, isEphemeral)) {
      if (!isEphemeral) {
        ws.send(JSON.stringify({ type: "error", message: "ส่งคำสั่งถี่เกินไป กรุณารอสักครู่" }));
      }
      return;
    }

    const att = ws.deserializeAttachment() || {};
    const room = await this.loadRoom();
    if (!room) {
      ws.send(JSON.stringify({ type: "error", message: "ไม่พบข้อมูลห้อง" }));
      return;
    }
    const actor = room.participants[att.memberId];
    if (!actor) {
      ws.send(JSON.stringify({ type: "error", message: "คุณไม่ได้อยู่ในห้องนี้แล้ว" }));
      return;
    }

    // 1) Ephemeral Real-Time Channel (60fps laser, live stroke, multi-capture hop — ZERO storage writes!)
    if (isEphemeral) {
      if ((msg.kind === "laser" || msg.kind === "stroke") && !this.isPrivileged(actor)) return;
      this.broadcast({ type: "ephemeral", kind: msg.kind, by: actor.memberId, data: msg.data }, ws);
      return;
    }

    const sendErr = (message) => ws.send(JSON.stringify({ type: "error", message, version: room.version }));
    const now = Date.now();

    // 2) Move submission (Live or Coach Explore)
    if (msg.type === "move") {
      const mutationId = String(msg.mutationId || "").slice(0, 80);
      if (mutationId && room.recentMutationIds.includes(mutationId)) {
        ws.send(JSON.stringify({ type: "ack", mutationId, version: room.version }));
        return;
      }

      const inCoach = !!msg.inCoachMode;
      if (inCoach) {
        if (!room.coachMode.active) return sendErr("ไม่ได้อยู่ในโหมดสอน");
        if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้นที่เดินในโหมดสอนได้");
        const lineId = room.coachMode.lineId || room.activeLineId;
        const ptr = Number.isInteger(room.coachMode.pointer) ? room.coachMode.pointer : room.pointer;
        const targetLine = room.lines[lineId] || room.lines.main;
        if (targetLine.moves.length >= MAX_MOVES_PER_LINE && ptr >= targetLine.moves.length - 1) {
          return sendErr("จำนวนตาเดินในสายนี้ครบตามขีดจำกัดแล้ว");
        }
        if (ptr < targetLine.moves.length - 1 && Object.keys(room.lines).length >= MAX_LINES) {
          return sendErr(`สร้างแนวเดินย่อยได้สูงสุด ${MAX_LINES} สายต่อห้อง`);
        }
        const res = Core.applyMoveToLines(room.lines, lineId, ptr, msg.path);
        if (!res.ok) return sendErr(res.message);
        room.coachMode.lineId = res.lineId;
        room.coachMode.pointer = res.pointer;
        room.version += 1;
        if (mutationId) room.recentMutationIds = [...room.recentMutationIds.slice(-63), mutationId];
        await this.saveRoom({ meta: true, lineIds: [res.lineId] });
        await this.scheduleNextAlarm(room);
        this.broadcastState(room, { lastEvent: "coach_move", mutationId, movePath: msg.path });
        return;
      }

      // Live Mode Move
      if (room.coachMode.active) return sendErr("กำลังอยู่ในโหมดสอน กรุณากลับสู่เกมจริงก่อนเดิน");
      if (!room.sessionStarted) return sendErr("ยังไม่ได้เริ่มการแข่งขัน");
      if (room.status === "finished") return sendErr("เกมจบแล้ว กรุณาเริ่มเกมใหม่");
      if (this.syncClockBeforeChange(room, now)) {
        room.version += 1;
        await this.saveRoom({ meta: true });
        await this.scheduleNextAlarm(room);
        this.broadcastState(room, { lastEvent: "clock_expired", result: room.result });
        return;
      }

      const canMoveLive = this.isPrivileged(actor) && room.mode === "practice"
        ? true
        : (actor.seat && actor.seat === room.turn);
      if (!canMoveLive) return sendErr("ยังไม่ถึงตาของคุณ หรือคุณไม่มีสิทธิ์เดินฝ่ายนี้");

      const liveLine = room.lines[room.activeLineId] || room.lines.main;
      if (liveLine.moves.length >= MAX_MOVES_PER_LINE && room.pointer >= liveLine.moves.length - 1) {
        return sendErr("จำนวนตาเดินในเกมนี้ครบตามขีดจำกัดแล้ว");
      }
      if (room.pointer < liveLine.moves.length - 1 && Object.keys(room.lines).length >= MAX_LINES) {
        return sendErr(`สร้างแนวเดินย่อยได้สูงสุด ${MAX_LINES} สายต่อห้อง`);
      }

      const res = Core.applyMoveToLines(room.lines, room.activeLineId, room.pointer, msg.path);
      if (!res.ok) return sendErr(res.message);

      // Update clock after legal move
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
      if (mutationId) room.recentMutationIds = [...room.recentMutationIds.slice(-63), mutationId];
      await this.saveRoom({ meta: true, lineIds: [res.lineId] });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room, { lastEvent: "move", mutationId, movePath: msg.path });
      return;
    }

    // 3) Toggle 2-State Coach / Explore Mode
    if (msg.type === "toggle_coach") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
      if (room.mode === "match" && room.status === "playing") return sendErr("ไม่อนุญาตเปิดโหมดสอนระหว่างการแข่งขัน");
      const active = !!msg.active;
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
        room.coachMode = { active: false, presenterId: null, lineId: room.activeLineId, pointer: room.pointer };
        if (room.clock.type !== "none" && room.sessionStarted && room.status === "playing") {
          room.clock.paused = false;
          room.clock.runningSince = now;
        }
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 4) Navigate Timeline in Coach Mode
    if (msg.type === "coach_navigate") {
      if (!this.isPrivileged(actor) || !room.coachMode.active) return;
      const lineId = room.lines[msg.lineId] ? msg.lineId : "main";
      const line = room.lines[lineId];
      const ptr = Math.max(-1, Math.min(line.moves.length - 1, Number(msg.pointer)));
      room.coachMode.lineId = lineId;
      room.coachMode.pointer = ptr;
      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room);
      return;
    }

    // 5) Undo / Redo (Practice mode, Host/Coach)
    if (msg.type === "undo" || msg.type === "redo") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
      if (room.mode === "match") return sendErr("โหมดจำลองการแข่งขันไม่อนุญาตให้ย้อนตา");
      if (room.coachMode.active) {
        const line = room.lines[room.coachMode.lineId] || room.lines.main;
        const delta = msg.type === "undo" ? -1 : 1;
        room.coachMode.pointer = Math.max(-1, Math.min(line.moves.length - 1, room.coachMode.pointer + delta));
      } else {
        const line = room.lines[room.activeLineId] || room.lines.main;
        const delta = msg.type === "undo" ? -1 : 1;
        const nextPtr = Math.max(-1, Math.min(line.moves.length - 1, room.pointer + delta));
        room.pointer = nextPtr;
        if (nextPtr < 0) {
          room.board = line.baseBoard.slice();
          room.turn = line.baseTurn;
          room.lastMove = null;
        } else {
          const m = line.moves[nextPtr];
          room.board = m.afterBoard.slice();
          room.turn = m.turnAfter;
          room.lastMove = { from: m.path[Math.max(0, m.path.length - 2)], to: m.path[m.path.length - 1] };
        }
        room.status = "playing";
        room.result = "";
        room.decision = { offer: null };
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 6) Annotations & Move Comment/Badge (Server-sanitized & pen-simplified!)
    if (msg.type === "annotations_update") {
      if (!this.isPrivileged(actor)) return;
      const key = String(msg.nodeKey || "main@-1").slice(0, 80);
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
      await this.saveRoom({ meta: true, annKeys: [key], deleteKeys });
      this.broadcastState(room);
      return;
    }

    if (msg.type === "move_meta") {
      if (!this.isPrivileged(actor)) return;
      const lineId = String(msg.lineId || "main");
      const line = room.lines[lineId];
      const ptr = Number(msg.pointer);
      if (line && line.moves[ptr]) {
        if (msg.comment !== undefined) line.moves[ptr].comment = String(msg.comment || "").slice(0, 300);
        if (msg.badge !== undefined) line.moves[ptr].badge = ["★", "!", "?"].includes(msg.badge) ? msg.badge : "";
        room.version += 1;
        await this.saveRoom({ meta: true, lineIds: [lineId] });
        this.broadcastState(room);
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
        room.decision = { offer: null };
        room.status = "finished";
        const resignSide = (this.isPrivileged(actor) && (msg.side === "red" || msg.side === "black")) ? msg.side : actorSeat;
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
      this.broadcastState(room);
      return;
    }

    // 8) Reset / Setup Board / Load TXT (cleans up old line:* and ann:* keys cleanly!)
    if (msg.type === "reset_board") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้นที่ตั้งกระดานใหม่ได้");
      const oldLineIds = Object.keys(room.lines || {});
      const oldAnnKeys = Object.keys(room.annotationSets || {});

      const board = Core.validBoard(msg.board) ? msg.board.slice() : Core.initialBoard();
      const turn = msg.turn === "black" ? "black" : "red";
      const lines = this.sanitizeIncomingLines(msg.lines, board, turn);
      const activeLineId = lines[msg.activeLineId] ? msg.activeLineId : "main";
      const targetLine = lines[activeLineId];
      const pointer = Number.isInteger(msg.pointer)
        ? Math.max(-1, Math.min(targetLine.moves.length - 1, msg.pointer))
        : targetLine.moves.length - 1;

      const newAnnSets = this.sanitizeIncomingAnnotationSets(msg.annotationSets);
      const deleteKeys = [
        ...oldLineIds.filter(id => !lines[id]).map(id => "line:" + id),
        ...oldAnnKeys.filter(k => !newAnnSets[k]).map(k => "ann:" + k)
      ];

      room.lines = lines;
      room.activeLineId = activeLineId;
      room.pointer = pointer;
      if (pointer < 0) {
        room.board = targetLine.baseBoard.slice();
        room.turn = targetLine.baseTurn;
        room.lastMove = null;
      } else {
        const m = targetLine.moves[pointer];
        room.board = m.afterBoard.slice();
        room.turn = m.turnAfter;
        room.lastMove = { from: m.path[Math.max(0, m.path.length - 2)], to: m.path[m.path.length - 1] };
      }
      room.status = "playing";
      room.result = "";
      room.decision = { offer: null };
      room.coachMode = { active: false, presenterId: null, lineId: activeLineId, pointer };
      room.annotationSets = newAnnSets;
      if (msg.title) room.title = String(msg.title).slice(0, 120);
      if (msg.notes !== undefined) room.notes = String(msg.notes).slice(0, 4000);
      if (room.clock.type !== "none") {
        room.clock.redMs = room.clock.baseSec * 1000;
        room.clock.blackMs = room.clock.baseSec * 1000;
        room.clock.paused = !room.sessionStarted;
        room.clock.runningSince = room.sessionStarted ? now : 0;
      }
      room.version += 1;
      await this.saveRoom({ all: true, deleteKeys });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 8.5) Rename Player / Member
    if (msg.type === "rename") {
      const newName = String(msg.name || "").trim().slice(0, 40);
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
        const targetId = msg.targetMemberId || actor.memberId;
        const target = room.participants[targetId];
        if (!target) return sendErr("ไม่พบสมาชิก");
        if (targetId !== actor.memberId && !this.isPrivileged(actor)) {
          return sendErr("คุณแก้ไขได้เฉพาะชื่อของตัวเองเท่านั้น");
        }
        target.name = newName;
        if (room.decision?.offer?.byMemberId === targetId) room.decision.offer.byName = newName;
      }

      room.version += 1;
      await this.saveRoom({ meta: true });
      this.broadcastState(room);
      return;
    }

    // 9) Room, Seat & Host Transfer Management
    if (msg.type === "seat_action") {
      const act = String(msg.action || "");
      if (act === "ready") {
        if (!actor.seat) return sendErr("ผู้ชมไม่ต้องกดพร้อม");
        actor.ready = !actor.ready;
      } else if (act === "start_match") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่เริ่มการแข่งขันได้");
        room.sessionStarted = true;
        room.status = "playing";
        room.result = "";
        if (room.clock.type !== "none") {
          room.clock.paused = false;
          room.clock.runningSince = now;
        }
      } else if (act === "set_meet") {
        if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้น");
        room.meetUrl = String(msg.meetUrl || "").trim().slice(0, 300);
      } else if (act === "set_clock") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่ตั้งเวลาได้");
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
        const target = room.participants[msg.targetMemberId];
        if (!target) return sendErr("ไม่พบสมาชิก");
        const seat = msg.seat === "red" || msg.seat === "black" ? msg.seat : null;
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        if (seat && room.seats[seat] && room.seats[seat] !== target.memberId) {
          const prev = room.participants[room.seats[seat]];
          if (prev) {
            prev.seat = null;
            if (prev.role === "player") prev.role = "observer";
          }
        }
        target.seat = seat;
        if (seat) {
          room.seats[seat] = target.memberId;
          if (target.role === "observer") target.role = "player";
        } else if (target.role === "player") {
          target.role = "observer";
        }
      } else if (act === "set_role") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้น");
        const target = room.participants[msg.targetMemberId];
        if (!target || target.memberId === room.hostMemberId) return sendErr("ไม่สามารถเปลี่ยน Role ของ Host ได้");
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        target.seat = null;
        target.role = msg.role === "coach" ? "coach" : "observer";
      } else if (act === "transfer_host") {
        if (actor.memberId !== room.hostMemberId) return sendErr("เฉพาะ Host เท่านั้นที่โอนสิทธิ์ Host ได้");
        const target = room.participants[msg.targetMemberId];
        if (!target || target.memberId === actor.memberId) return sendErr("ไม่พบสมาชิกปลายทาง");
        actor.role = "coach"; // Previous host retains coaching rights
        target.role = "host";
        room.hostMemberId = target.memberId;
        room.hostOfflineSince = this.getOnlineMemberIds().has(target.memberId) ? 0 : now;
      } else if (act === "claim_host") {
        if (actor.memberId === room.hostMemberId) return sendErr("คุณเป็น Host อยู่แล้ว");
        const onlineSet = this.getOnlineMemberIds();
        if (onlineSet.has(room.hostMemberId)) return sendErr("Host ยังออนไลน์อยู่ในห้อง");
        if (!room.hostOfflineSince || now - room.hostOfflineSince < HOST_OFFLINE_CLAIM_MS) {
          const waitSec = Math.ceil((HOST_OFFLINE_CLAIM_MS - (now - (room.hostOfflineSince || now))) / 1000);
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
        const target = room.participants[msg.targetMemberId];
        if (!target || target.memberId === room.hostMemberId) return sendErr("ไม่สามารถนำ Host ออกได้");
        if (target.seat && room.seats[target.seat] === target.memberId) room.seats[target.seat] = null;
        delete room.participants[target.memberId];
        for (const sock of this.ctx.getWebSockets()) {
          const a = sock.deserializeAttachment() || {};
          if (a.memberId === target.memberId) { try { sock.close(4000, "Removed"); } catch (_) {} }
        }
      } else {
        return sendErr("คำสั่งไม่ถูกต้อง");
      }
      room.version += 1;
      await this.saveRoom({ meta: true });
      await this.scheduleNextAlarm(room);
      this.broadcastState(room);
      return;
    }
  }
}
