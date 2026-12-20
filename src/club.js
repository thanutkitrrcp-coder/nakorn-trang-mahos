// ============================================================================
// NAKORN TRANG MAHOS — Club store (v5.18, Phase 3): athlete records that only the teacher can read
// One SQLite-backed Durable Object ("club") holds:
//   teacher         { salt, hash, iter, at }        password hashed with PBKDF2-SHA-256
//   sessions        { sha256(token): expiresAt }    teacher sign-ins (30 days)
//   ath:<id>        athlete profile + consent record + sha256 of the PIN
//   pin:<sha256>    → athlete id
//   dev:<sha256>    { athId, at, lastSync }         a student's device linked with the PIN
//   d:<id>:<key>    training record of one athlete (see public/js/club.js SYNC_KEYS)
//   rep:<seq>       v5.19: a copy of an error report / "แจ้งปัญหา" note (newest MAX_REPORTS kept)
//   repSeq          number of the newest report
// Students' devices can only WRITE their own record (with the device token they got for the PIN).
// Every read goes through a teacher session. Nothing here is logged.
// ============================================================================
import { DurableObject } from "cloudflare:workers";
import { SYNC_KEYS, SYNC_MAX_BYTES, PIN_LENGTH, mergeSynced, cleanProfile, athleteSummary } from "../public/js/club.js";

// SHA-256 of the one-time setup code given to the teacher (the code itself is not in the repository).
// v5.18.1: 24 characters from a 32-letter alphabet = 120 bits. It works ONCE: setting the teacher
// password with it retires it, and the server then makes its own recovery code, shown only on the
// teacher's screen (stored here as a hash), for a forgotten password. Each use of a recovery code
// replaces it with a new one.
export const DEFAULT_SETUP_HASH = "b9169c91ba88f21ef8700dc3fffe82a2cf3c71529770f039deb61840e498bd07";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newRecoveryCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const chars = [...bytes].map(b => CODE_ALPHABET[b % 32]).join("");  // 256 % 32 == 0: no bias
  return chars.replace(/(.{4})(?=.)/g, "$1-");
}

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 8;
const PBKDF2_ITER = 100000;           // the most Workers allow
const MIN_PASSWORD = 8;
const MAX_ATHLETES = 300;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILS = 8;            // per 15 min for the whole club
const MAX_PIN_FAILS = 25;             // per 15 min for the whole club
const MAX_BODY = SYNC_MAX_BYTES + 4096;
export const MAX_REPORTS = 300;       // v5.19: newest error reports kept for the teacher
const repKey = (n) => "rep:" + String(n).padStart(10, "0");

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function sha256Hex(s) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(String(s)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function randomToken(n = 32) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }
function randomPin() {
  const a = crypto.getRandomValues(new Uint32Array(1))[0] % 10 ** PIN_LENGTH;
  return String(a).padStart(PIN_LENGTH, "0");
}
function newAthleteId() { return "A" + randomToken(6).replace(/[-_]/g, "x"); }
async function pbkdf2(password, saltB64, iter) {
  const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256);
  return b64url(new Uint8Array(bits));
}
function sameString(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
export function normalizeSetupCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(.{4})(?=.)/g, "$1-"); }

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
const fail = (message, status = 400, extra = {}) => json({ ok: false, message, ...extra }, status);

function bearer(request) {
  const h = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,100})$/.exec(h);
  return m ? m[1] : "";
}

async function readJson(request) {
  const cl = Number(request.headers.get("content-length") || 0);
  if (cl > MAX_BODY) return { tooBig: true };
  const text = await request.text();
  if (text.length > MAX_BODY) return { tooBig: true };
  try { const v = JSON.parse(text || "{}"); return { body: v && typeof v === "object" && !Array.isArray(v) ? v : {} }; } catch (_) { return { body: {} }; }
}

export class ClubStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env || {};
  }

  setupHash() { return String(this.env.CLUB_SETUP_HASH || DEFAULT_SETUP_HASH).toLowerCase(); }

  // ---------------------------------------------------------------- lockouts
  async tooManyFails(kind, max) {
    const fails = (await this.ctx.storage.get("fails")) || {};
    const now = Date.now();
    const list = (fails[kind] || []).filter(t => now - t < FAIL_WINDOW_MS);
    return list.length >= max;
  }
  async noteFail(kind) {
    const fails = (await this.ctx.storage.get("fails")) || {};
    const now = Date.now();
    fails[kind] = [...(fails[kind] || []).filter(t => now - t < FAIL_WINDOW_MS), now].slice(-60);
    await this.ctx.storage.put({ fails });
  }

  // ---------------------------------------------------------------- teacher sessions
  async newSession() {
    const token = randomToken();
    const now = Date.now();
    const sessions = (await this.ctx.storage.get("sessions")) || {};
    for (const [k, exp] of Object.entries(sessions)) if (exp < now) delete sessions[k];
    const keys = Object.keys(sessions).sort((a, b) => sessions[a] - sessions[b]);
    while (keys.length >= MAX_SESSIONS) delete sessions[keys.shift()];
    sessions[await sha256Hex(token)] = now + SESSION_MS;
    await this.ctx.storage.put({ sessions });
    return token;
  }
  async isTeacher(request) {
    const t = bearer(request);
    if (!t) return false;
    const sessions = (await this.ctx.storage.get("sessions")) || {};
    const exp = sessions[await sha256Hex(t)];
    return !!exp && exp > Date.now();
  }

  // ---------------------------------------------------------------- athletes
  async listAthletes() {
    const map = await this.ctx.storage.list({ prefix: "ath:" });
    return [...map.values()];
  }
  async athleteData(id) {
    const keys = Object.keys(SYNC_KEYS).map(k => `d:${id}:${k}`);
    const got = await this.ctx.storage.get(keys);
    const data = {};
    for (const k of Object.keys(SYNC_KEYS)) {
      const v = got.get(`d:${id}:${k}`);
      if (v !== undefined) data[k] = v;
    }
    return data;
  }
  publicAthlete(a) {
    const { pinHash, ...rest } = a;
    return rest;
  }
  async setPin(a) {
    if (a.pinHash) await this.ctx.storage.delete("pin:" + a.pinHash);
    // revoke the devices linked with the old PIN
    const devs = await this.ctx.storage.list({ prefix: "dev:" });
    const drop = [...devs.entries()].filter(([, d]) => d.athId === a.id).map(([k]) => k);
    if (drop.length) await this.ctx.storage.delete(drop);
    let pin, h;
    for (let i = 0; i < 20; i++) {
      pin = randomPin();
      h = await sha256Hex("pin:" + pin);
      if (!(await this.ctx.storage.get("pin:" + h))) break;
    }
    a.pinHash = h;
    a.devices = 0;
    await this.ctx.storage.put({ ["pin:" + h]: a.id, ["ath:" + a.id]: a });
    return pin;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/club/, "") || "/";
    const method = request.method;
    const st = this.ctx.storage;

    // ---------- v5.19: error reports from the Worker (never reachable from outside, see worker.js) ----------
    if (path === "/_inbox/report" && method === "POST") {
      const { body, tooBig } = await readJson(request);
      if (tooBig || !body.kind) return fail("bad", 400);
      const seq = ((await st.get("repSeq")) || 0) + 1;
      const rep = { ...body, seq, at: new Date().toISOString() };
      await st.put({ repSeq: seq, [repKey(seq)]: rep });
      if (seq > MAX_REPORTS) await st.delete(repKey(seq - MAX_REPORTS));
      return json({ ok: true, seq });
    }

    // ---------- open to everyone ----------
    if (path === "/status" && method === "GET") {
      const teacher = await st.get("teacher");
      const isT = await this.isTeacher(request);
      return json({ ok: true, ready: !!teacher, teacher: isT, ...(isT ? { hasRecovery: !!teacher.recoveryHash } : {}) });
    }

    if (path === "/setup" && method === "POST") {
      const { body, tooBig } = await readJson(request);
      if (tooBig) return fail("ข้อมูลใหญ่เกินกำหนด", 413);
      if (await this.tooManyFails("login", MAX_LOGIN_FAILS)) return fail("ลองผิดหลายครั้งเกินไป รอ 15 นาทีแล้วลองใหม่", 429);
      const code = normalizeSetupCode(body.code);
      const given = code ? await sha256Hex(code) : "";
      const old = await st.get("teacher");
      const used = (await st.get("usedSetup")) || [];
      // which code opens the door: the server's own recovery code once there is one, otherwise the
      // setup code from the deploy, which can be used only once
      const expected = old?.recoveryHash || (used.includes(this.setupHash()) ? "" : this.setupHash());
      if (!given || !expected || !sameString(given, expected)) {
        await this.noteFail("login");
        return fail(old?.recoveryHash ? "รหัสกู้คืนไม่ถูกต้อง" : "รหัสตั้งค่าไม่ถูกต้อง หรือถูกใช้ไปแล้ว", 403);
      }
      const password = String(body.password || "");
      if (password.length < MIN_PASSWORD || password.length > 200) return fail(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD} ตัว`);
      const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
      const recoveryCode = newRecoveryCode();
      const teacher = { salt, iter: PBKDF2_ITER, hash: await pbkdf2(password, salt, PBKDF2_ITER), at: new Date().toISOString(), recoveryHash: await sha256Hex(recoveryCode) };
      // setting the password again signs out every other device; the code just used is retired
      await st.put({ teacher, sessions: {}, usedSetup: [...new Set([...used, this.setupHash()])].slice(-10) });
      return json({ ok: true, token: await this.newSession(), recoveryCode });
    }

    if (path === "/login" && method === "POST") {
      const { body, tooBig } = await readJson(request);
      if (tooBig) return fail("ข้อมูลใหญ่เกินกำหนด", 413);
      const teacher = await st.get("teacher");
      if (!teacher) return fail("ยังไม่ได้ตั้งรหัสผ่านครู", 409, { needSetup: true });
      if (await this.tooManyFails("login", MAX_LOGIN_FAILS)) return fail("ลองผิดหลายครั้งเกินไป รอ 15 นาทีแล้วลองใหม่", 429);
      const h = await pbkdf2(String(body.password || ""), teacher.salt, teacher.iter);
      if (!sameString(h, teacher.hash)) {
        await this.noteFail("login");
        return fail("รหัสผ่านไม่ถูกต้อง", 403);
      }
      return json({ ok: true, token: await this.newSession() });
    }

    // A student's device: PIN → device token (write-only access to that athlete's record)
    if (path === "/link" && method === "POST") {
      const { body, tooBig } = await readJson(request);
      if (tooBig) return fail("ข้อมูลใหญ่เกินกำหนด", 413);
      if (await this.tooManyFails("pin", MAX_PIN_FAILS)) return fail("มีการใส่ PIN ผิดหลายครั้ง รอ 15 นาทีแล้วลองใหม่", 429);
      const pin = String(body.pin || "").replace(/\D/g, "");
      const athId = pin.length === PIN_LENGTH ? await st.get("pin:" + await sha256Hex("pin:" + pin)) : null;
      const a = athId ? await st.get("ath:" + athId) : null;
      if (!a) {
        await this.noteFail("pin");
        return fail("PIN ไม่ถูกต้อง ถามครูอีกครั้ง", 403);
      }
      if (!a.consent) return fail("ครูยังไม่ได้บันทึกใบยินยอมของผู้ปกครอง จึงยังเชื่อมไม่ได้", 409);
      const token = randomToken();
      a.devices = (a.devices || 0) + 1;
      await st.put({ ["dev:" + await sha256Hex(token)]: { athId: a.id, at: new Date().toISOString(), lastSync: "" }, ["ath:" + a.id]: a });
      return json({ ok: true, token, nickname: a.nickname });
    }

    if (path === "/sync" && method === "POST") {
      const t = bearer(request);
      const devKey = t ? "dev:" + await sha256Hex(t) : "";
      const dev = devKey ? await st.get(devKey) : null;
      const a = dev ? await st.get("ath:" + dev.athId) : null;
      if (!a) return fail("เครื่องนี้ไม่ได้เชื่อมกับชมรมแล้ว", 401, { unlinked: true });
      if (!a.consent) return fail("ยังไม่มีใบยินยอมของผู้ปกครอง", 409);
      const { body, tooBig } = await readJson(request);
      if (tooBig) return fail("ข้อมูลครั้งนี้ใหญ่เกินไป", 413, { tooBig: true });
      const data = body.data && typeof body.data === "object" ? body.data : {};
      const put = {};
      let n = 0;
      for (const key of Object.keys(SYNC_KEYS)) {
        if (!(key in data)) continue;
        const cur = await st.get(`d:${a.id}:${key}`);
        const next = mergeSynced(key, cur, data[key]);
        if (next !== undefined && next !== cur) { put[`d:${a.id}:${key}`] = next; n++; }
      }
      const now = new Date().toISOString();
      a.lastSync = now;
      put["ath:" + a.id] = a;
      put[devKey] = { ...dev, lastSync: now };
      await st.put(put);
      return json({ ok: true, keys: n, at: now, nickname: a.nickname });
    }

    if (path === "/unlink" && method === "POST") {
      const t = bearer(request);
      if (t) {
        const devKey = "dev:" + await sha256Hex(t);
        const dev = await st.get(devKey);
        if (dev) {
          await st.delete(devKey);
          const a = await st.get("ath:" + dev.athId);
          if (a) { a.devices = Math.max(0, (a.devices || 1) - 1); await st.put({ ["ath:" + a.id]: a }); }
        }
      }
      return json({ ok: true });
    }

    // ---------- teacher only below ----------
    if (!(await this.isTeacher(request))) return fail("ต้องเข้าสู่ระบบครูก่อน", 401, { signedOut: true });

    if (path === "/logout" && method === "POST") {
      const sessions = (await st.get("sessions")) || {};
      delete sessions[await sha256Hex(bearer(request))];
      await st.put({ sessions });
      return json({ ok: true });
    }

    if (path === "/password" && method === "POST") {
      const { body } = await readJson(request);
      const teacher = await st.get("teacher");
      const old = await pbkdf2(String(body.oldPassword || ""), teacher.salt, teacher.iter);
      if (!sameString(old, teacher.hash)) { await this.noteFail("login"); return fail("รหัสผ่านเดิมไม่ถูกต้อง", 403); }
      const password = String(body.password || "");
      if (password.length < MIN_PASSWORD || password.length > 200) return fail(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD} ตัว`);
      teacher.hash = await pbkdf2(password, teacher.salt, teacher.iter);
      teacher.at = new Date().toISOString();
      await st.put({ teacher, sessions: {} });
      return json({ ok: true, token: await this.newSession() });
    }

    // a new recovery code (the old one stops working); needs the password again
    if (path === "/recovery" && method === "POST") {
      const { body } = await readJson(request);
      const teacher = await st.get("teacher");
      const h = await pbkdf2(String(body.password || ""), teacher.salt, teacher.iter);
      if (!sameString(h, teacher.hash)) { await this.noteFail("login"); return fail("รหัสผ่านไม่ถูกต้อง", 403); }
      const recoveryCode = newRecoveryCode();
      teacher.recoveryHash = await sha256Hex(recoveryCode);
      const used = (await st.get("usedSetup")) || [];
      await st.put({ teacher, usedSetup: [...new Set([...used, this.setupHash()])].slice(-10) });
      return json({ ok: true, recoveryCode });
    }

    if (path === "/athletes" && method === "GET") {
      const list = await this.listAthletes();
      const today = String(url.searchParams.get("today") || "").match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
      const out = [];
      for (const a of list) {
        const s = athleteSummary(await this.athleteData(a.id), today || undefined);
        out.push({
          ...this.publicAthlete(a),
          summary: {
            games: s.games.all.n, ai: s.games.ai, aiTop: s.aiTop, accuracy: s.reviews.recent ?? s.reviews.avg,
            puzzleRate: s.puzzles.rate, puzzlesTried: s.puzzles.tried, mastered: s.puzzles.mastered,
            streak: s.streak, active14: s.active14, lastActive: s.lastActive
          }
        });
      }
      out.sort((x, y) => String(x.classroom || "").localeCompare(String(y.classroom || ""), "th") || String(x.nickname).localeCompare(String(y.nickname), "th"));
      return json({ ok: true, athletes: out });
    }

    if (path === "/athletes" && method === "POST") {
      const { body } = await readJson(request);
      const r = cleanProfile(body);
      if (!r.ok) return fail(r.message);
      const count = (await st.list({ prefix: "ath:" })).size;
      if (count >= MAX_ATHLETES) return fail(`ชมรมมีนักกีฬาครบ ${MAX_ATHLETES} คนแล้ว`);
      const a = { id: newAthleteId(), createdAt: new Date().toISOString(), consent: null, devices: 0, lastSync: "", ...r.profile };
      const pin = await this.setPin(a);
      return json({ ok: true, athlete: this.publicAthlete(a), pin });
    }

    // v5.19: error reports and "แจ้งปัญหา" notes, newest first (teacher only)
    if (path === "/reports" && method === "GET") {
      const map = await st.list({ prefix: "rep:" });
      const reports = [...map.values()].reverse();
      return json({ ok: true, latest: (await st.get("repSeq")) || 0, reports });
    }
    if (path === "/reports" && method === "DELETE") {
      const map = await st.list({ prefix: "rep:" });
      if (map.size) await st.delete([...map.keys()]);
      return json({ ok: true });
    }

    if (path === "/export" && method === "GET") {
      const list = await this.listAthletes();
      const athletes = [];
      for (const a of list) athletes.push({ profile: this.publicAthlete(a), data: await this.athleteData(a.id) });
      return json({ ok: true, exportedAt: new Date().toISOString(), athletes });
    }

    const m = /^\/athletes\/(A[A-Za-z0-9]{6,12})(\/pin)?$/.exec(path);
    if (m) {
      const a = await st.get("ath:" + m[1]);
      if (!a) return fail("ไม่พบนักกีฬาคนนี้", 404);
      if (m[2] && method === "POST") {
        const pin = await this.setPin(a);
        return json({ ok: true, pin, athlete: this.publicAthlete(a) });
      }
      if (m[2]) return fail("ไม่รองรับ", 405);
      if (method === "GET") {
        const data = await this.athleteData(a.id);
        return json({ ok: true, athlete: this.publicAthlete(a), summary: athleteSummary(data, url.searchParams.get("today") || undefined), data });
      }
      if (method === "PATCH") {
        const { body } = await readJson(request);
        const r = cleanProfile(body, { requireNickname: false });
        if (!r.ok) return fail(r.message);
        Object.assign(a, r.profile, { updatedAt: new Date().toISOString() });
        await st.put({ ["ath:" + a.id]: a });
        return json({ ok: true, athlete: this.publicAthlete(a) });
      }
      if (method === "DELETE") {
        // everything about this athlete goes: profile, PIN, linked devices, training record
        const keys = ["ath:" + a.id, ...Object.keys(SYNC_KEYS).map(k => `d:${a.id}:${k}`)];
        if (a.pinHash) keys.push("pin:" + a.pinHash);
        const devs = await st.list({ prefix: "dev:" });
        for (const [k, d] of devs.entries()) if (d.athId === a.id) keys.push(k);
        await st.delete(keys);
        return json({ ok: true });
      }
      if (method === "POST" && url.searchParams.get("clear") === "data") {
        await st.delete(Object.keys(SYNC_KEYS).map(k => `d:${a.id}:${k}`));
        return json({ ok: true });
      }
    }

    return fail("ไม่พบ", 404);
  }
}
