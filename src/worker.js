// ============================================================================
// NAKORN TRANG MAHOS TRAINING ONLINE — Cloudflare Worker + Durable Object v5.3
// Zero-latency WebSocket Rooms (SQLite-backed Durable Objects on Free Plan)
// ============================================================================
import { DurableObject } from "cloudflare:workers";
import * as Core from "../public/mahos-core.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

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
      return jsonResponse({ ok: true, version: Core.APP_VERSION, engine: "cloudflare-do-sqlite" });
    }

    // Create a new room
    if (path === "/api/rooms" && request.method === "POST") {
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

    // Static assets (public/index.html, public/mahos-core.js, etc.)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  }
};

// ============================================================================
// DURABLE OBJECT: MahosRoom (In-memory Stateful Actor + SQLite Persistence)
// ============================================================================

export class MahosRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
  }

  async loadRoom() {
    if (!this.room) {
      this.room = await this.ctx.storage.get("room") || null;
    }
    return this.room;
  }

  async saveRoom() {
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    await this.ctx.storage.put("room", this.room);
  }

  cleanName(v, fallback = "ผู้เล่น") {
    return String(v || "").trim().slice(0, 40) || fallback;
  }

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
      return true; // expired
    }
    return false;
  }

  async updateClockAlarm(room) {
    if (this.isClockActive(room) && room.clock.runningSince) {
      const rem = room.turn === "red" ? room.clock.redMs : room.clock.blackMs;
      if (rem > 0) {
        await this.ctx.storage.setAlarm(Date.now() + rem + 150);
        return;
      }
    }
    try { await this.ctx.storage.deleteAlarm(); } catch (_) {}
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;
    const expired = this.syncClockBeforeChange(room, Date.now());
    if (expired) {
      room.version += 1;
      await this.saveRoom();
      this.broadcastState(room, { lastEvent: "clock_expired", result: room.result });
    } else {
      await this.updateClockAlarm(room);
    }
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
      const lines = (body.lines && body.lines.main) ? body.lines : { main: Core.newLine("main", "แนวหลัก", initBoard, initTurn) };
      const activeLineId = lines[body.activeLineId] ? body.activeLineId : "main";
      const pointer = Number.isInteger(body.pointer) ? Math.max(-1, Math.min(lines[activeLineId].moves.length - 1, body.pointer)) : -1;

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
      // Zero-Friction: Practice rooms start immediately; Match rooms wait for Ready & Start
      const sessionStarted = mode !== "match";
      if (sessionStarted && clock.type !== "none") {
        clock.paused = false;
        clock.runningSince = now;
      }

      this.room = {
        code,
        createdAt: now,
        updatedAt: now,
        version: 1,
        hostMemberId: memberId,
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
        annotationSets: body.annotationSets && typeof body.annotationSets === "object" ? body.annotationSets : {},
        coachMode: { active: false, presenterId: null, lineId: activeLineId, pointer },
        decision: { offer: null },
        clock,
        seats: { red: host.seat === "red" ? memberId : null, black: null },
        seatLabels: { red: "", black: "" },
        participants: { [memberId]: host },
        recentMutationIds: []
      };

      await this.saveRoom();
      await this.updateClockAlarm(this.room);
      return jsonResponse({ ok: true, code, token, memberId, room: this.publicRoom(this.room, memberId) });
    }

    // 2. Lobby preview
    if (url.pathname === "/lobby") {
      const room = await this.loadRoom();
      if (!room) return jsonResponse({ ok: false, message: "ไม่พบห้อง หรือรหัสห้องไม่ถูกต้อง" }, 404);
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
      if (!room) return jsonResponse({ ok: false, message: "ไม่พบห้อง หรือรหัสห้องไม่ถูกต้อง" }, 404);
      const body = await request.json();
      const memberId = "M-" + crypto.randomUUID().slice(0, 10);
      const token = crypto.randomUUID();
      let desiredRole = body.desiredRole === "observer" ? "observer" : "player";
      if (room.joinPolicy === "observer-only") desiredRole = "observer";

      let seat = null;
      if (desiredRole === "player") {
        if (!room.seats.red) seat = "red";
        else if (!room.seats.black) seat = "black";
        else desiredRole = "observer"; // Gracefully join as observer if full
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
      await this.saveRoom();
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

      // Send immediate snapshot to joining client + notify others of online presence
      server.send(JSON.stringify({ type: "state", room: this.publicRoom(room, actor.memberId) }));
      this.broadcastState(room);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  async webSocketClose(ws) {
    const room = await this.loadRoom();
    if (room) this.broadcastState(room);
  }

  async webSocketError(ws) {
    try { ws.close(); } catch (_) {}
    const room = await this.loadRoom();
    if (room) this.broadcastState(room);
  }

  async webSocketMessage(ws, rawMessage) {
    let msg;
    try { msg = JSON.parse(typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage)); }
    catch (_) { return; }

    // Fast ping for clock offset calibration
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", clientTime: msg.clientTime, serverNow: Date.now() }));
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
    if (msg.type === "ephemeral") {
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
        const res = Core.applyMoveToLines(room.lines, lineId, ptr, msg.path);
        if (!res.ok) return sendErr(res.message);
        room.coachMode.lineId = res.lineId;
        room.coachMode.pointer = res.pointer;
        room.version += 1;
        if (mutationId) room.recentMutationIds = [...room.recentMutationIds.slice(-63), mutationId];
        await this.saveRoom();
        this.broadcastState(room, { lastEvent: "coach_move", mutationId });
        return;
      }

      // Live Mode Move
      if (room.coachMode.active) return sendErr("กำลังอยู่ในโหมดสอน กรุณากลับสู่เกมจริงก่อนเดิน");
      if (!room.sessionStarted) return sendErr("ยังไม่ได้เริ่มการแข่งขัน");
      if (room.status === "finished") return sendErr("เกมจบแล้ว กรุณาเริ่มเกมใหม่");
      if (this.syncClockBeforeChange(room, now)) {
        room.version += 1;
        await this.saveRoom();
        this.broadcastState(room, { lastEvent: "clock_expired", result: room.result });
        return;
      }

      const canMoveLive = this.isPrivileged(actor) && room.mode === "practice"
        ? true
        : (actor.seat && actor.seat === room.turn);
      if (!canMoveLive) return sendErr("ยังไม่ถึงตาของคุณ หรือคุณไม่มีสิทธิ์เดินฝ่ายนี้");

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
      await this.saveRoom();
      await this.updateClockAlarm(room);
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
      await this.saveRoom();
      await this.updateClockAlarm(room);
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
      await this.saveRoom();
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
      await this.saveRoom();
      await this.updateClockAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 6) Annotations & Move Comment/Badge
    if (msg.type === "annotations_update") {
      if (!this.isPrivileged(actor)) return;
      const key = String(msg.nodeKey || "main@-1").slice(0, 80);
      room.annotationSets = room.annotationSets || {};
      room.annotationSets[key] = Array.isArray(msg.items) ? msg.items.slice(-200) : [];
      room.version += 1;
      await this.saveRoom();
      this.broadcastState(room);
      return;
    }

    if (msg.type === "move_meta") {
      if (!this.isPrivileged(actor)) return;
      const line = room.lines[msg.lineId];
      const ptr = Number(msg.pointer);
      if (line && line.moves[ptr]) {
        if (msg.comment !== undefined) line.moves[ptr].comment = String(msg.comment || "").slice(0, 300);
        if (msg.badge !== undefined) line.moves[ptr].badge = ["★", "!", "?"].includes(msg.badge) ? msg.badge : "";
        room.version += 1;
        await this.saveRoom();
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
      const otherSeat = actorSeat === "red" ? "black" : "red";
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
      await this.saveRoom();
      await this.updateClockAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 8) Reset / Setup Board / Load TXT
    if (msg.type === "reset_board") {
      if (!this.isPrivileged(actor)) return sendErr("เฉพาะ Host/Coach เท่านั้นที่ตั้งกระดานใหม่ได้");
      const board = Core.validBoard(msg.board) ? msg.board.slice() : Core.initialBoard();
      const turn = msg.turn === "black" ? "black" : "red";
      const lines = (msg.lines && msg.lines.main) ? msg.lines : { main: Core.newLine("main", "แนวหลัก", board, turn) };
      const activeLineId = lines[msg.activeLineId] ? msg.activeLineId : "main";
      const targetLine = lines[activeLineId];
      const pointer = Number.isInteger(msg.pointer) ? Math.max(-1, Math.min(targetLine.moves.length - 1, msg.pointer)) : targetLine.moves.length - 1;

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
      room.annotationSets = msg.annotationSets && typeof msg.annotationSets === "object" ? msg.annotationSets : {};
      if (msg.title) room.title = String(msg.title).slice(0, 120);
      if (msg.notes !== undefined) room.notes = String(msg.notes).slice(0, 4000);
      if (room.clock.type !== "none") {
        room.clock.redMs = room.clock.baseSec * 1000;
        room.clock.blackMs = room.clock.baseSec * 1000;
        room.clock.paused = !room.sessionStarted;
        room.clock.runningSince = room.sessionStarted ? now : 0;
      }
      room.version += 1;
      await this.saveRoom();
      await this.updateClockAlarm(room);
      this.broadcastState(room);
      return;
    }

    // 8.5) Rename Player / Member (Everyone can rename themselves; Host/Coach can rename any member or seat label)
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
          if (room.decision?.offer?.byMemberId === seatedId) {
            room.decision.offer.byName = newName;
          }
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
        if (room.decision?.offer?.byMemberId === targetId) {
          room.decision.offer.byName = newName;
        }
      }

      room.version += 1;
      await this.saveRoom();
      this.broadcastState(room);
      return;
    }

    // 9) Room & Seat Management (Ready, Start Match, Assign Seat, Swap, Kick, Meet URL, Clock)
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
      await this.saveRoom();
      await this.updateClockAlarm(room);
      this.broadcastState(room);
      return;
    }
  }
}
