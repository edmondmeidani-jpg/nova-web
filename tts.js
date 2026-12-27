// Rodoc – Asistenti (Gemini): biseda + zëri "Algieba"
// Çelësi NUK vendoset këtu. Vendoset te Supabase → Edge Functions → Secrets si GEMINI_API_KEY.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const G = "https://generativelanguage.googleapis.com/v1beta/models";
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const picked = { chat: null, tts: null };

// Liston modelet që lejon çelësi dhe zgjedh më të riun që përshtatet
async function listModels(key) {
  try {
    const r = await fetch(`${G}?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    return (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => m.name.replace(/^models\//, ""));
  } catch (_) { return []; }
}
const ver = (n) => { const m = n.match(/(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
function best(list, kind) {
  const L = list.filter((n) => kind === "tts" ? /tts/.test(n) : /flash/.test(n) && !/tts|image|live|audio|embed|vision|computer|thinking/.test(n));
  return L.sort((a, b) => (ver(b) - ver(a)) || (/preview|exp/.test(a) ? 1 : 0) - (/preview|exp/.test(b) ? 1 : 0))[0];
}

// Provon modelet një nga një; kur Google sugjeron model tjetër, e provon atë
async function callGemini(key, kind, payload, pref) {
  const first = kind === "tts"
    ? [Deno.env.get("TTS_MODEL"), pref, picked.tts, "gemini-flash-tts-latest", "gemini-2.5-flash-preview-tts"]
    : [Deno.env.get("CHAT_MODEL"), pref, picked.chat, "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-flash-latest"];
  const t0 = Date.now(); const tried = new Set(); const queue = first.filter(Boolean); let last = null, listed = false;
  while (queue.length || !listed) {
    if (!queue.length) { listed = true; const b = best(await listModels(key), kind); if (b) queue.push(b); continue; }
    const m = queue.shift(); if (tried.has(m)) continue; tried.add(m);
    let r, j;
    try { r = await fetch(`${G}/${m}:generateContent`, { method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(14000) }); j = await r.json().catch(() => ({})); }
    catch (e) { last = { error: { message: m + ": " + String(e) } }; continue; }
    console.log("gemini", kind, m, r.status, (j?.error?.message || "").slice(0, 160));
    if (r.status === 400 && payload.generationConfig?.thinkingConfig && /thinking/i.test(j?.error?.message || "")) { delete payload.generationConfig.thinkingConfig; tried.delete(m); queue.unshift(m); continue; }
    if (r.ok && j?.candidates?.length) { picked[kind] = m; return { j, m }; }
    last = j;
    const msg = j?.error?.message || "";
    const sug = msg.match(/use (?:model )?models\/([\w.\-]+)/i);
    if (sug && !tried.has(sug[1]) && (kind !== "tts" || /tts/.test(sug[1]))) queue.unshift(sug[1]);
    if (tried.size > 6 || Date.now() - t0 > 40000) break;
  }
  return { j: last, m: null };
}

/* ---- Njoftimet push (FCM v1) ---- */
const SB_URL = Deno.env.get("SUPABASE_URL") || "https://ufyutlhqopvzbeewmfkq.supabase.co";
const SB_PUB = "sb_publishable_ATMsdiJGdR0lyFEpNZ2IPg_SBOKrdXs";
let gTok = null, gExp = 0;
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uS = (s) => b64u(new TextEncoder().encode(s));
async function googleToken(sa) {
  if (gTok && Date.now() < gExp - 60000) return gTok;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64uS(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64uS(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k, new TextEncoder().encode(unsigned));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + unsigned + "." + b64u(sig) });
  const j = await r.json(); if (!j.access_token) throw new Error("google token: " + JSON.stringify(j).slice(0, 200));
  gTok = j.access_token; gExp = Date.now() + (j.expires_in || 3600) * 1000; return gTok;
}
const rpc = (fn, args, at) => fetch(SB_URL + "/rest/v1/rpc/" + fn, { method: "POST", headers: { apikey: SB_PUB, Authorization: "Bearer " + at, "Content-Type": "application/json" }, body: JSON.stringify(args) });

/* ---- Web Push (iPhone / shfletues) — RFC 8291 + VAPID ---- */
const ub64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const n = a.reduce((x, y) => x + y.length, 0), o = new Uint8Array(n); let i = 0; for (const b of a) { o.set(b, i); i += b.length; } return o; };
const hmacB = async (key, data) => new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));
const te = (s) => new TextEncoder().encode(s);
async function vapidAuth(endpoint) {
  const pub = Deno.env.get("VAPID_PUBLIC") || "", prv = Deno.env.get("VAPID_PRIVATE") || "";
  if (!pub || !prv) throw new Error("VAPID mungon");
  const P = ub64(pub.trim()); const jwk = { kty: "EC", crv: "P-256", x: b64u(P.slice(1, 33)), y: b64u(P.slice(33, 65)), d: prv.trim(), ext: true };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const u = b64uS(JSON.stringify({ typ: "JWT", alg: "ES256" })) + "." + b64uS(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://edmondmeidani-jpg.github.io/nova-web/" }));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te(u)));
  return "vapid t=" + u + "." + b64u(sig) + ", k=" + pub.trim();
}
async function webPushEncrypt(sub, payload) {
  const ua = ub64(sub.keys.p256dh), auth = ub64(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const prkKey = await hmacB(auth, shared);
  const ikm = (await hmacB(prkKey, cat(te("WebPush: info\0"), ua, asPub, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacB(salt, ikm);
  const cek = (await hmacB(prk, cat(te("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacB(prk, cat(te("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, cat(te(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
async function webPushSend(tokenJson, msg, at) {
  let sub; try { sub = JSON.parse(tokenJson); } catch (_) { return false; }
  if (!sub || !sub.endpoint || !sub.keys) return false;
  const body = await webPushEncrypt(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, { method: "POST", headers: { Authorization: await vapidAuth(sub.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" }, body });
  if (r.status === 404 || r.status === 410) { if (at) await rpc("drop_push_token", { t: tokenJson }, at).catch(() => {}); return false; }
  return r.ok;
}
function preview(body) {
  try { const m = JSON.parse(body); if (m.img) return "📷 Foto"; if (m.video) return "🎬 Video"; if (m.st) return m.st; if (m.t) return String(m.t); } catch (_) {}
  return String(body || "");
}
async function sendPush(body) {
  const raw = Deno.env.get("FCM_SA");
  if (!body.at || !body.to) return json({ error: "bad request" }, 400);
  const sa = raw ? JSON.parse(raw) : null;
  const kind = ["follow", "like", "cmt", "call", "miss", "missv"].includes(body.kind) ? body.kind : "msg";
  const miss = kind === "miss" || kind === "missv";
  let r = await rpc("push_targets2", { to_uid: body.to, kind: miss ? "call" : kind }, body.at);
  if (!r.ok && kind === "msg") r = await rpc("push_targets", { to_uid: body.to }, body.at);
  if (!r.ok) return json({ error: "targets " + r.status + " " + (await r.text()).slice(0, 200) }, 502);
  const rows = await r.json(); if (!rows.length) return json({ text: "ok", sent: 0 });
  let gt = null; let sent = 0;
  for (const row of rows.slice(0, 10)) {
    const who = String(row.sender_name || "Rodoc");
    const title = kind === "msg" || kind === "call" || miss ? who : "Rodoc";
    const txt = miss ? (kind === "missv" ? "🎥 Missed video call" : "📞 Missed call") : kind === "call" ? "📞 " + who + " is calling you…" : kind === "follow" ? who + " started following you" : kind === "like" ? who + " liked your post ❤️" : kind === "cmt" ? who + " commented: " + String(row.body || "").slice(0, 100) : preview(row.body).slice(0, 140);
    const tag = (miss ? "call" : kind) + "_" + who;
    const an = { channel_id: kind === "msg" || kind === "call" || miss ? "rodoc_msg" : "rodoc_act", tag, icon: "ic_stat_rodoc", color: "#5e5ce6",
      default_sound: true, default_vibrate_timings: true, notification_priority: "PRIORITY_HIGH", visibility: "PUBLIC" };
    if (row.sender_avatar && /^https:\/\//.test(row.sender_avatar)) an.image = row.sender_avatar;
    if (String(row.token).startsWith("{")) { try { if (await webPushSend(row.token, { title, body: txt, kind, from: who, tag }, body.at)) sent++; } catch (_) {} continue; }
    if (!sa) continue; if (!gt) gt = await googleToken(sa);
    /* thirrja: mesazh pa njoftim, që aplikacioni të hapë vetë ekranin e plotë të thirrjes (edhe kur është i mbyllur) */
    const msg = kind === "call"
      ? { token: row.token, data: { kind, from: who, cid: String(body.cid || ""), video: body.video ? "1" : "0", dk: String(body.dk || "").slice(0, 64) }, android: { priority: "HIGH", ttl: "45s" } }
      : { token: row.token, notification: { title, body: txt }, data: { kind, from: who }, android: { priority: "HIGH", notification: an } };
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: "POST", headers: { Authorization: "Bearer " + gt, "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg }) });
    if (res.ok) sent++;
    else { const e = await res.text(); if (/UNREGISTERED|NOT_FOUND/.test(e)) await rpc("drop_push_token", { t: row.token }, body.at).catch(() => {}); }
  }
  return json({ text: "ok", sent });
}

/* ===== LIVE (LiveKit) ===== */
const LK_URL = "wss://rodoc-5da8wwe0.livekit.cloud";
const LK_HTTP = LK_URL.replace("wss://", "https://");
let lkPair = null;
const hmac = async (secret, data) => { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))); };
async function lkJwt(key, secret, claims) {
  const now = Math.floor(Date.now() / 1000);
  const u = b64uS(JSON.stringify({ alg: "HS256", typ: "JWT" })) + "." + b64uS(JSON.stringify({ iss: key, nbf: now - 10, exp: now + 6 * 3600, ...claims }));
  return u + "." + b64u(await hmac(secret, u));
}
function lkCandidates() {
  const all = (Deno.env.get("LIVEKIT_API_KEY") || "") + "\n" + (Deno.env.get("LIVEKIT_API_SECRET") || "") + "\n" + (Deno.env.get("LIVEKIT_URL") || "");
  const keys = new Set(), secs = new Set();
  const mk = /LIVEKIT_API_KEY\s*=\s*([A-Za-z0-9]+)/.exec(all); if (mk) keys.add(mk[1]);
  const ms = /LIVEKIT_API_SECRET\s*=\s*([A-Za-z0-9]+)/.exec(all); if (ms) secs.add(ms[1]);
  for (const t of all.match(/[A-Za-z0-9]+/g) || []) { if (/^API[A-Za-z0-9]{6,20}$/.test(t)) keys.add(t); else if (t.length >= 30) secs.add(t); }
  keys.add("APIAjiSzX2WLEtr");
  return { keys: [...keys], secs: [...secs] };
}
async function lkPairGet() {
  if (lkPair) return lkPair;
  const { keys, secs } = lkCandidates();
  for (const k of keys) for (const s of secs) {
    const t = await lkJwt(k, s, { sub: "rodoc-check", video: { roomList: true } });
    const r = await fetch(LK_HTTP + "/twirp/livekit.RoomService/ListRooms", { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: "{}" });
    if (r.ok) { lkPair = { k, s }; return lkPair; }
  }
  throw new Error("LiveKit keys do not match (keys " + keys.length + ", secrets " + secs.length + ")");
}
async function whoAmI(at) {
  const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_PUB, Authorization: "Bearer " + at } });
  if (!r.ok) throw new Error("not signed in"); return await r.json();
}
async function lkToken(body) {
  if (!body.at || !body.room) return json({ error: "bad request" }, 400);
  const u = await whoAmI(body.at);
  const room = String(body.room).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  let host = room === "live_" + u.id;
  const cm = /^call_(\d+)$/.exec(room);
  if (cm) {
    const r = await fetch(SB_URL + "/rest/v1/calls?id=eq." + cm[1] + "&select=caller,callee,status", { headers: { apikey: SB_PUB, Authorization: "Bearer " + body.at } });
    const row = r.ok ? (await r.json())[0] : null;
    if (!row || (row.caller !== u.id && row.callee !== u.id)) return json({ error: "not your call" }, 403);
    host = true;
  }
  const { k, s } = await lkPairGet();
  const token = await lkJwt(k, s, { sub: u.id + (host && !cm ? "" : "_" + Math.random().toString(36).slice(2, 7)), name: String(body.name || "").slice(0, 40),
    video: { room, roomJoin: true, canPublish: host, canSubscribe: true, canPublishData: true } });
  return json({ text: "ok", token, url: LK_URL, host });
}
async function liveNotify(body) {
  const raw = Deno.env.get("FCM_SA"); if (!body.at) return json({ text: "ok", sent: 0 });
  const sa = raw ? JSON.parse(raw) : null;
  const r = await rpc("live_targets", {}, body.at);
  if (!r.ok) return json({ error: "live_targets " + r.status + " " + (await r.text()).slice(0, 200) }, 502);
  const rows = await r.json(); if (!rows.length) return json({ text: "ok", sent: 0 });
  let gt = null; let sent = 0;
  for (const row of rows.slice(0, 500)) {
    const who = String(row.host_name || "Rodoc");
    if (String(row.token).startsWith("{")) { try { if (await webPushSend(row.token, { title: "🔴 " + who + " is LIVE", body: String(row.title || "Join now!").slice(0, 100), kind: "live", room: String(row.room), from: who, tag: "live_" + row.room }, body.at)) sent++; } catch (_) {} continue; }
    if (!sa) continue; if (!gt) gt = await googleToken(sa);
    const an = { channel_id: "rodoc_act", tag: "live_" + row.room, icon: "ic_stat_rodoc", color: "#ff2d55", default_sound: true, default_vibrate_timings: true, notification_priority: "PRIORITY_HIGH", visibility: "PUBLIC" };
    if (row.host_avatar && /^https:\/\//.test(row.host_avatar)) an.image = row.host_avatar;
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: "POST", headers: { Authorization: "Bearer " + gt, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { token: row.token, notification: { title: "🔴 " + who + " is LIVE", body: String(row.title || "Join now!").slice(0, 100) }, data: { kind: "live", room: String(row.room), from: who }, android: { priority: "HIGH", notification: an } } }) });
    if (res.ok) sent++;
  }
  return json({ text: "ok", sent });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    if (body.mode === "vapid") return json({ key: (Deno.env.get("VAPID_PUBLIC") || "").trim() });
    if (body.mode === "push") return await sendPush(body);
    if (body.mode === "lk") return await lkToken(body);
    if (body.mode === "golive") return await liveNotify(body);
    const key = Deno.env.get("GEMINI_API_KEY");
    if (!key) return json({ error: "missing key" }, 500);

    if (body.mode === "caption") {
      if (!body.audio || !body.audio.data) return json({ error: "no audio" }, 400);
      const lang = String(body.lang || "").slice(0, 30);
      const prompt = "Transcribe the speech in this audio exactly as spoken" + (lang ? " (spoken language: " + lang + ")" : " in its original language") + ". Do not translate. Return ONLY a JSON array of caption segments: [{\"s\":start_seconds,\"e\":end_seconds,\"t\":\"text\"}], each segment at most 6 words, times relative to the start of this audio. If there is no speech, return [].";
      const { j, m } = await callGemini(key, "chat", { contents: [{ role: "user", parts: [{ inlineData: { mimeType: String(body.audio.mime || "audio/wav").split(";")[0], data: String(body.audio.data) } }, { text: prompt }] }], generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } } }, body.model);
      const out = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      return out ? json({ text: out, model: m }) : json({ error: (j?.error?.message || JSON.stringify(j)).slice(0, 400) }, 502);
    }
    if (body.mode === "chat") {
      const msgs = Array.isArray(body.messages) ? body.messages.slice(-14) : [];
      const contents = msgs.filter((m) => m && m.content).map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content).slice(0, 4000) }] }));
      if (body.audio && body.audio.data) {
        contents.push({ role: "user", parts: [{ inlineData: { mimeType: String(body.audio.mime || "audio/webm").split(";")[0], data: String(body.audio.data) } }, { text: "(Mesazh me zë. Kupto gjuhën që flet dhe përgjigju në atë gjuhë, SHKURT: 1–2 fjali të thjeshta, si në bisedë me zë, pa lista dhe pa emoji. Fillo përgjigjen me [[you:...]] me fjalët e tij të shkruara saktë.)" }] });
      }
      while (contents.length && contents[0].role !== "user") contents.shift();
      if (!contents.length) return json({ text: "" });
      const tc = Date.now(); const { j, m } = await callGemini(key, "chat", { systemInstruction: { parts: [{ text: String(body.system || "").slice(0, 12000) }] }, contents, generationConfig: { temperature: 0.6, maxOutputTokens: 450, thinkingConfig: { thinkingLevel: "low" } } }, body.model);
      const out = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      console.log("chat done", m, Date.now() - tc, "ms");
      return out ? json({ text: out, model: m }) : json({ error: (j?.error?.message || JSON.stringify(j)).slice(0, 400) }, 502);
    }

    const t = String(body.text || "").replace(/[*_#`]/g, "").slice(0, 700).trim();
    if (!t) return new Response("empty", { status: 400, headers: cors });
    const voice = Deno.env.get("TTS_VOICE") || "Algieba";
    const { j } = await callGemini(key, "tts", {
      contents: [{ parts: [{ text: t }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }, body.model);
    const part = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData;
    const b64 = part?.data;
    if (!b64) return new Response(JSON.stringify(j).slice(0, 500), { status: 502, headers: cors });
    const mt = String(part.mimeType || "audio/L16;rate=24000").toLowerCase();
    console.log("tts mime", mt);
    const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // nëse vjen gati (wav/mp3/ogg), dërgoje siç është
    if (/wav|mpeg|mp3|ogg|webm|aac|mp4/.test(mt)) return new Response(raw, { headers: { ...cors, "Content-Type": mt.split(";")[0] } });
    const rate = parseInt((mt.match(/rate=(\d+)/) || [])[1] || "24000", 10);
    const pcm = raw;
    { const n = pcm.length >> 1, f = Math.min(Math.round(rate * 0.05), n >> 2), v = new DataView(pcm.buffer);
      for (let i = 0; i < f; i++) { const g = i / f; v.setInt16(i * 2, v.getInt16(i * 2, true) * g, true); const k = (n - 1 - i) * 2; v.setInt16(k, v.getInt16(k, true) * g, true); } }
    const wav = new Uint8Array(44 + pcm.length);
    const dv = new DataView(wav.buffer);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) wav[o + i] = s.charCodeAt(i); };
    w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, "data"); dv.setUint32(40, pcm.length, true); wav.set(pcm, 44);
    return new Response(wav, { headers: { ...cors, "Content-Type": "audio/wav" } });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
