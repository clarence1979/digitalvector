// dv-forms: the three forms on digitalvector.com.au (Contact, Join the list, the seller waitlist) send here.
// Every message must carry a Cloudflare Turnstile token, checked with Cloudflare before anything happens.
//   POST /contact   emails the message to CONTACT_TO through Cloudflare Email Routing (the MAIL binding)
//   POST /list      adds the address to the newsletter_signups table in Supabase
//   POST /waitlist  adds the seller to the cb_seller_waitlist table in Supabase
// Settings (Workers & Pages > dv-forms > Settings > Variables and Secrets):
//   TURNSTILE_SECRET     secret  the Turnstile widget's secret key
//   MAIL_FROM            text    the address emails come from; must be on a domain with Email Routing switched on
// Missing settings, a missing token or a failed check: nothing is sent or saved.
// Database: this Worker reaches Supabase with the public key plus its own key in an "x-dv-key" header. That key is
// worked out from TURNSTILE_SECRET, so there is nothing extra to store. Supabase keeps only a one-way hash of it
// (dv_private.server_keys) and lets that key add rows to the two sign-up tables and nothing else.
// GET /fingerprint shows the hash to register. If TURNSTILE_SECRET changes, register the new one.
import { EmailMessage } from "cloudflare:email";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const ORIGINS = ["https://digitalvector.com.au", "https://www.digitalvector.com.au"];
const TS_HOSTS = ["digitalvector.com.au", "www.digitalvector.com.au"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNTS = ["Under 25", "25 to 100", "100 to 500", "More than 500"];
const TOPICS = ["The Innovative Teacher Hub", "Custom software", "Consultancy", "Books and courseware", "Selling on the Hub", "Something else"];

const oneLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").trim();
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/(.{76})/g, "$1\r\n");
const encWord = (s) => "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?=";

function reply(status, body, origin) {
  const h = { "content-type": "application/json", "cache-control": "no-store", vary: "Origin" };
  if (origin) h["access-control-allow-origin"] = origin;
  return new Response(JSON.stringify(body), { status, headers: h });
}

async function turnstile(token, ip, action, env) {
  if (!env.TURNSTILE_SECRET) { console.error("TURNSTILE_SECRET is not set"); return "error"; }
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip) body.set("remoteip", ip);
  let r;
  try {
    r = await (await fetch(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(8000) })).json();
  } catch (e) {
    console.error("Turnstile check could not run:", e?.message || e);
    return "error";
  }
  if (!r.success) { console.log("Turnstile refused:", (r["error-codes"] || []).join(",")); return "fail"; }
  const hosts = env.TURNSTILE_TEST_HOST ? [...TS_HOSTS, env.TURNSTILE_TEST_HOST] : TS_HOSTS;
  if (!hosts.includes(r.hostname) || (action === "contact" ? r.action !== action : r.action && r.action !== action)) {
    console.log("Turnstile token from the wrong place:", r.hostname, r.action);
    return "fail";
  }
  return "ok";
}

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function dbKey(env) {
  if (!env.TURNSTILE_SECRET) return "";
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TURNSTILE_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "dvk_" + b64url(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("dv-forms:database-key:v1")));
}
const fingerprint = async (env) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(await dbKey(env))));

async function supa(env, path, init = {}) {
  const headers = { apikey: env.SUPABASE_ANON_KEY, authorization: "Bearer " + env.SUPABASE_ANON_KEY, "x-dv-key": await dbKey(env),
    "content-type": "application/json", ...(init.headers || {}) };
  return fetch(env.SUPABASE_URL + "/rest/v1/" + path, { ...init, headers, signal: AbortSignal.timeout(8000) });
}

async function contact(f, env) {
  if (!env.MAIL_FROM) { console.error("MAIL_FROM is not set"); return [503, { error: "The form is not working right now." }]; }
  const v = { name: oneLine(f.get("name")).slice(0, 120), email: oneLine(f.get("email")), message: String(f.get("message") || "").trim() };
  const topic = TOPICS.includes(f.get("topic")) ? f.get("topic") : "Something else";
  if (!EMAIL_RE.test(v.email) || v.email.length > 200) return [400, { error: "Enter your email address first, so we can reply." }];
  if (!v.message) return [400, { error: "Write a short message first." }];
  if (v.message.length > 5000) return [400, { error: "That message is too long. Keep it under 5,000 characters." }];
  const body = [`Topic: ${topic}`, `Name: ${v.name || "(not given)"}`, `Email: ${v.email}`, "", v.message, "",
    "-- sent from the contact form on digitalvector.com.au"].join("\r\n");
  const domain = env.MAIL_FROM.split("@")[1];
  const raw = [
    `From: ${encWord("Digital Vector website")} <${env.MAIL_FROM}>`,
    `To: <${env.CONTACT_TO}>`,
    `Reply-To: <${v.email}>`,
    `Subject: ${encWord(topic + " enquiry" + (v.name ? ": " + v.name.slice(0, 60) : ""))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(body),
  ].join("\r\n");
  try {
    await env.MAIL.send(new EmailMessage(env.MAIL_FROM, env.CONTACT_TO, raw));
  } catch (e) {
    console.error("contact email failed:", e?.message || e);
    return [502, { error: "The message did not send." }];
  }
  return [200, { ok: true }];
}

async function list(f, env) {
  const email = oneLine(f.get("email")).toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return [400, { error: "Enter your email address first." }];
  try {
    const found = await supa(env, "newsletter_signups?select=id&limit=1&email=eq." + encodeURIComponent(email));
    if (found.ok && (await found.json()).length) return [200, { ok: true, already: true }];
    const r = await supa(env, "newsletter_signups", { method: "POST", headers: { prefer: "return=minimal" },
      body: JSON.stringify({ email, source: "digitalvector.com.au" }) });
    if (!r.ok) { console.error("list insert failed:", r.status, await r.text()); return [502, { error: "The sign-up did not save." }]; }
  } catch (e) {
    console.error("list insert failed:", e?.message || e);
    return [502, { error: "The sign-up did not save." }];
  }
  return [200, { ok: true }];
}

async function waitlist(f, env) {
  const s = (k, max) => oneLine(f.get(k)).slice(0, max) || null;
  const row = { email: oneLine(f.get("email")).toLowerCase(), store_name: s("store_name", 120), store_url: s("store_url", 300),
    resource_count: COUNTS.includes(f.get("resource_count")) ? f.get("resource_count") : null, makes: s("makes", 500),
    source: "digitalvector.com.au" };
  if (!EMAIL_RE.test(row.email) || row.email.length > 254) return [400, { error: "Enter your email address first." }];
  try {
    const r = await supa(env, "cb_seller_waitlist", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(row) });
    if (!r.ok) { console.error("waitlist insert failed:", r.status, await r.text()); return [502, { error: "The waitlist did not save." }]; }
  } catch (e) {
    console.error("waitlist insert failed:", e?.message || e);
    return [502, { error: "The waitlist did not save." }];
  }
  return [200, { ok: true }];
}

// Contact is the only route changed here; keep the existing list and waitlist protocol.
async function readContact(req) {
  const max = 65536;
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded") ||
      !req.body || Number(req.headers.get("content-length")) > max) throw new Error("invalid contact body");
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new Error("oversize"); }
      text += decoder.decode(value, { stream: true });
    }
    return new URLSearchParams(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

const ROUTES = { "/contact": contact, "/list": list, "/waitlist": waitlist };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = ORIGINS.includes(req.headers.get("origin")) ? req.headers.get("origin") : "";
    if (url.pathname === "/fingerprint" && req.method === "GET")      // safe to show: the key cannot be worked back from it
      return reply(200, { database_key_fingerprint: env.TURNSTILE_SECRET ? await fingerprint(env) : null }, "");
    const handler = ROUTES[url.pathname];
    if (!handler) return reply(404, { error: "Not found." }, origin);
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin || ORIGINS[0],
        "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "Origin" } });
    }
    if (req.method !== "POST") return reply(405, { error: "Method not allowed." }, origin);
    if (!origin && !env.TURNSTILE_TEST_HOST) return reply(403, { error: "Not allowed." }, "");

    const ip = req.headers.get("cf-connecting-ip") || "";
    if (env.RL_FORMS && ip) {
      const { success } = await env.RL_FORMS.limit({ key: ip });
      if (!success) return reply(429, { error: "Too many messages. Please wait a minute." }, origin);
    }
    let f;
    try { f = url.pathname === "/contact" ? await readContact(req) : await req.formData(); } catch { console.info("form_rejected", "bad_body"); return reply(400, { error: "Bad form." }, origin); }
    if (f.getAll("company").some(Boolean)) { console.info("form_rejected", "honeypot"); return reply(200, { ok: true }, origin); }        // the hidden trap box: a bot filled it in

    const token = String(f.get("cf-turnstile-response") || "");
    if (!token || token.length > 2048 || (url.pathname === "/contact" && f.getAll("cf-turnstile-response").length !== 1)) return reply(400, { error: "The spam check has not finished yet. Wait a moment, then send again." }, origin);
    const check = await turnstile(token, ip, url.pathname.slice(1), env);
    if (check === "error") return reply(503, { error: "The spam check is not working right now." }, origin);
    if (check !== "ok") return reply(403, { error: "The spam check did not pass. Reload the page and try again." }, origin);
    const [status, body] = await handler(f, env);
    return reply(status, body, origin);
  },
};
