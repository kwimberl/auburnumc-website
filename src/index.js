/**
 * Auburn United Methodist Church website Worker
 * - Redirects www.auburnumcva.org to auburnumcva.org (REDIRECT_HOSTS and
 *   CANONICAL_HOST are vars in wrangler.jsonc).
 * - Redirects addresses from the old WordPress site to their new homes.
 * - Serves the static site from the ASSETS binding. On any hostname other
 *   than CANONICAL_HOST (a workers.dev preview, for example) pages are marked
 *   noindex so search engines never pick up a preview copy.
 * - Handles the two forms:
 *     POST /api/contact         contact/index.html
 *     POST /api/facilities-use  facilities-use/index.html
 *   Each is validated, then emailed to MAIL_TO via Microsoft Graph (app-only /
 *   client credentials), sent as MAIL_SENDER with the submitter as Reply-To.
 *
 * Same design as the smartwebusa-website and knoxtaxes-website Workers.
 *
 * Required secrets (set with `wrangler secret put` or in the dashboard):
 *   TENANT_ID, CLIENT_ID, CLIENT_SECRET
 * Required vars (in wrangler.jsonc):
 *   MAIL_SENDER, MAIL_TO (one address, or several separated by commas)
 * Optional (Cloudflare Turnstile — enforced once BOTH are set):
 *   TURNSTILE_SITEKEY + TURNSTILE_HOSTNAMES (vars in wrangler.jsonc),
 *   TURNSTILE_SECRET (secret)
 *
 * Spam defenses, in order: honeypot, per-IP flood guard, same-origin check,
 * signed form token (proves the page's JS ran and the form was open a few
 * seconds), strict per-IP hourly cap, Turnstile, then content checks.
 * Obvious bots are silently dropped (they see "sent"); borderline messages
 * are delivered with a "[Possible spam]" subject prefix.
 * GET on either form path hands the page its form token and the Turnstile
 * site key.
 */

// Strict per-IP cap on form attempts (see FormIpLimiter).
const IP_MAX_ATTEMPTS = 10;
const IP_WINDOW_MS = 60 * 60 * 1000;
const TOKEN_MIN_AGE_MS = 3 * 1000;
const TOKEN_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// One entry per form. `page` is where the visitor is sent back to, `action`
// must match data-action on the Turnstile widget in that page, and `read`
// turns the posted fields into an email (or returns null if they are invalid).
const FORMS = {
  "/api/contact": { page: "/contact/", anchor: "#contact-form", action: "contact", read: readContact },
  "/api/facilities-use": { page: "/facilities-use/", anchor: "#facilities-form", action: "facilities", read: readFacilities },
};

// Addresses from the old WordPress site that have no page here.
const GONE_TO_HOME = [/^\/events?(\/|$)/, /^\/calendar-embed(\/|$)/, /^\/hello-world/, /^\/category\//, /^\/author\//, /^\/feed\/?$/];
const OLD_SITEMAPS = /^\/(sitemap_index|wp-sitemap|page-sitemap|post-sitemap|tribe_events-sitemap|category-sitemap|author-sitemap)\.xml$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const redirectTo = canonicalRedirect(url, env) || legacyRedirect(url);
    if (redirectTo) {
      return new Response(null, { status: 301, headers: { Location: redirectTo } });
    }

    const form = FORMS[url.pathname];
    if (form) {
      if (request.method === "GET") return handleFormConfig(env);
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
      }
      return handleForm(form, request, env, ctx);
    }

    // Everything else is a static asset.
    const response = await env.ASSETS.fetch(request);
    if (isPreviewHost(url, env)) {
      const marked = new Response(response.body, response);
      marked.headers.set("X-Robots-Tag", "noindex");
      return marked;
    }
    return response;
  },
};

function isLocal(host) {
  return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
}

// True on any real hostname that is not the canonical one (workers.dev previews).
function isPreviewHost(url, env) {
  const canonical = (env.CANONICAL_HOST || "").trim().toLowerCase();
  const host = url.hostname.toLowerCase();
  return Boolean(canonical) && host !== canonical && !isLocal(host);
}

// Returns the URL to redirect to when the request arrived on one of the
// REDIRECT_HOSTS (www), or "" when it should be served as-is. Preview
// hostnames and local dev are never redirected.
function canonicalRedirect(url, env) {
  const canonical = (env.CANONICAL_HOST || "").trim().toLowerCase();
  if (!canonical) return "";
  const aliases = new Set(
    (env.REDIRECT_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)
  );
  if (!aliases.has(url.hostname.toLowerCase())) return "";
  return `https://${canonical}${url.pathname}${url.search}`;
}

function legacyRedirect(url) {
  if (OLD_SITEMAPS.test(url.pathname)) return `${url.origin}/sitemap.xml`;
  if (GONE_TO_HOME.some((re) => re.test(url.pathname))) return `${url.origin}/`;
  return "";
}

// Durable Object: sliding-window counter for one IP address.
export class FormIpLimiter {
  constructor(state) {
    this.state = state;
  }

  async fetch() {
    const now = Date.now();
    const hits = ((await this.state.storage.get("hits")) || []).filter((t) => now - t < IP_WINDOW_MS);
    if (hits.length >= IP_MAX_ATTEMPTS) return new Response("limited", { status: 429 });
    hits.push(now);
    await this.state.storage.put("hits", hits);
    // Clean up once the window has passed so idle IPs leave nothing stored.
    await this.state.storage.setAlarm(now + IP_WINDOW_MS);
    return new Response("ok");
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

function redirect(path) {
  return new Response(null, { status: 303, headers: { Location: path } });
}

function back(form, query) {
  return redirect(`${form.page}?${query}${form.anchor}`);
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function field(form, name) {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
}

function turnstileEnabled(env) {
  return Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SITEKEY);
}

// Bots get the same "sent" redirect as real users so they learn nothing.
function dropAsSpam(form, reason, request) {
  console.log("Form spam dropped:", form.action, reason, request.headers.get("CF-Connecting-IP") || "");
  return back(form, "sent=1");
}

async function hmacHex(env, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode("form-token:" + env.CLIENT_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function handleFormConfig(env) {
  const ts = String(Date.now());
  const body = {
    token: `${ts}.${await hmacHex(env, ts)}`,
    turnstileSiteKey: turnstileEnabled(env) ? env.TURNSTILE_SITEKEY : "",
  };
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Returns "ok", "expired" (real user left the tab open too long), or "bad".
async function checkFormToken(env, token) {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return "bad";
  const expected = await hmacHex(env, m[1]);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ m[2].charCodeAt(i);
  if (diff !== 0) return "bad";
  const age = Date.now() - Number(m[1]);
  if (age < TOKEN_MIN_AGE_MS) return "bad";
  return age > TOKEN_MAX_AGE_MS ? "expired" : "ok";
}

const URL_RE = /(https?:\/\/|www\.)\S+/i;
const MARKUP_RE = /<\s*a\s[^>]*href|\[\/?url\b|\[link=/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function validPhone(phone) {
  const digits = phone.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15;
}

function row(label, value) {
  return `<tr><td valign="top"><strong>${esc(label)}</strong></td><td>${esc(value).replace(/\n/g, "<br>") || "<em>(none)</em>"}</td></tr>`;
}

function emailBody(heading, rows, footer) {
  return `
    <h2>${esc(heading)}</h2>
    <table cellpadding="6" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">
      ${rows.join("\n      ")}
    </table>
    <p style="color:#888;font-size:12px">${esc(footer)}</p>`;
}

// Each read* function returns null when the submission is invalid, otherwise:
//   { subject, html, replyTo: { address, name },
//     names: [...]   short fields a person types a name or number into,
//     text: "..."    the free-text field }
function readContact(form) {
  const d = {
    first_name: field(form, "first_name"),
    last_name: field(form, "last_name"),
    phone: field(form, "phone"),
    email: field(form, "email"),
    message: field(form, "message"),
  };
  const required = ["first_name", "last_name", "phone", "email"];
  if (required.some((k) => !d[k]) || required.some((k) => d[k].length > 200) ||
      d.message.length > 5000 || !EMAIL_RE.test(d.email) || !validPhone(d.phone)) {
    return null;
  }
  const name = `${d.first_name} ${d.last_name}`;
  return {
    subject: `Website message from ${name}`,
    html: emailBody("New message from auburnumcva.org", [
      row("Name", name),
      row("Phone", d.phone),
      row("Email", d.email),
      row("Message", d.message),
    ], "Sent from the contact form on auburnumcva.org. Reply to this email to answer the sender."),
    replyTo: { address: d.email, name },
    names: [d.first_name, d.last_name, d.phone],
    text: d.message,
  };
}

function readFacilities(form) {
  const d = {
    applicant_first: field(form, "applicant_first"),
    applicant_last: field(form, "applicant_last"),
    contact_first: field(form, "contact_first"),
    contact_last: field(form, "contact_last"),
    member_here: field(form, "member_here"),
    member_other: field(form, "member_other"),
    email: field(form, "email"),
    phone: field(form, "phone"),
    purpose: field(form, "purpose"),
    attendance: field(form, "attendance"),
    event_date: field(form, "event_date"),
    event_time: field(form, "event_time"),
    agree: field(form, "agree"),
  };
  const short = ["applicant_first", "applicant_last", "contact_first", "contact_last", "email", "phone",
    "attendance", "event_date", "event_time"];
  const yesNo = (v) => v === "yes" || v === "no";
  if (short.some((k) => !d[k]) || short.some((k) => d[k].length > 200) ||
      !d.purpose || d.purpose.length > 5000 ||
      !yesNo(d.member_here) || !yesNo(d.member_other) || d.agree !== "yes" ||
      !EMAIL_RE.test(d.email) || !validPhone(d.phone) ||
      !/^\d{1,5}$/.test(d.attendance) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(d.event_date) || !/^\d{2}:\d{2}$/.test(d.event_time)) {
    return null;
  }
  const applicant = `${d.applicant_first} ${d.applicant_last}`;
  const contact = `${d.contact_first} ${d.contact_last}`;
  return {
    subject: `Facilities use request — ${d.event_date} (${applicant})`,
    html: emailBody("New facilities use request from auburnumcva.org", [
      row("Applicant", applicant),
      row("Primary contact", contact),
      row("Member of this church", d.member_here === "yes" ? "Yes" : "No"),
      row("Member of another church", d.member_other === "yes" ? "Yes" : "No"),
      row("Email", d.email),
      row("Phone", d.phone),
      row("Purpose of use", d.purpose),
      row("Estimated attendance", d.attendance),
      row("Date of event", d.event_date),
      row("Time of event", d.event_time),
      row("Agreed to guidelines", "Yes"),
    ], "Sent from the facilities use form on auburnumcva.org. Reply to this email to answer the applicant."),
    replyTo: { address: d.email, name: contact },
    names: [d.applicant_first, d.applicant_last, d.contact_first, d.contact_last, d.phone],
    text: d.purpose,
  };
}

// Signals only a bot produces: links or markup where a person types a name.
function hardSpamReason(msg) {
  if (msg.names.some((v) => URL_RE.test(v))) return "url in a name or phone field";
  if (MARKUP_RE.test(msg.text)) return "link markup in message";
  return "";
}

// Signals a real person could trip; these are delivered but flagged.
function softSpamReason(msg) {
  const links = (msg.text.match(new RegExp(URL_RE, "gi")) || []).length;
  if (links >= 2) return "multiple links in message";
  if (/[Ѐ-ӿ一-鿿؀-ۿ]/.test(msg.text + msg.names.join(" "))) return "non-Latin script";
  if (msg.names[0] && msg.names[1] && msg.names[0].toLowerCase() === msg.names[1].toLowerCase()) {
    return "first and last name identical";
  }
  return "";
}

async function handleForm(form, request, env, ctx) {
  let posted;
  try {
    posted = await request.formData();
  } catch (e) {
    return back(form, "error=1");
  }

  // 1) Honeypot — a hidden field real users never see. If filled, silently drop.
  if (field(posted, "website") !== "") {
    return dropAsSpam(form, "honeypot", request);
  }

  // Flood guard (FORM_RATE_LIMITER binding in wrangler.jsonc). Cheap and
  // approximate: counters are per edge server, so it stops bursts, not slow
  // drips. The strict per-IP cap is the Durable Object check below. Fails open.
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.FORM_RATE_LIMITER) {
    try {
      const { success } = await env.FORM_RATE_LIMITER.limit({ key: `form:${ip}` });
      if (!success) {
        console.log("Form rate limited:", ip);
        return back(form, "error=rate");
      }
    } catch (e) {
      console.error("Rate limiter error:", e && e.message);
    }
  }

  // 2) The POST must come from our own page, not another site or a script.
  const origin = request.headers.get("Origin");
  if (origin && origin !== "null" && origin !== new URL(request.url).origin) {
    return dropAsSpam(form, `cross-origin post from ${origin}`, request);
  }

  // 3) Signed form token, issued to the page's JS by GET on the form path.
  const tokenState = await checkFormToken(env, field(posted, "form_token"));
  if (tokenState === "expired") return back(form, "error=expired");
  if (tokenState !== "ok") return dropAsSpam(form, "missing or invalid form token", request);

  // Strict per-IP cap, counted in a Durable Object (one per IP, so the count is
  // exact across all edge servers). Only attempts with a valid form token are
  // counted; bots without one were already dropped above. Fails open.
  if (env.FORM_IP_LIMITER) {
    try {
      const stub = env.FORM_IP_LIMITER.get(env.FORM_IP_LIMITER.idFromName(ip));
      const r = await stub.fetch("https://limiter/hit");
      if (r.status === 429) {
        console.log("Form hourly limit reached:", ip);
        return back(form, "error=rate");
      }
    } catch (e) {
      console.error("IP limiter error:", e && e.message);
    }
  }

  // 4) Cloudflare Turnstile verification (once the site key and secret are configured).
  if (turnstileEnabled(env)) {
    const token = posted.get("cf-turnstile-response");
    const hostnames = new Set(
      (env.TURNSTILE_HOSTNAMES || "").split(",").map((h) => h.trim()).filter(Boolean)
    );
    if (typeof token !== "string" || token.length === 0 || token.length > 2048 || hostnames.size === 0) {
      return back(form, "error=captcha");
    }
    try {
      const v = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip === "unknown" ? "" : ip }),
      });
      if (!v.ok) throw new Error(`siteverify ${v.status}`);
      const out = await v.json();
      if (!out.success || out.action !== form.action || !hostnames.has(out.hostname)) {
        console.log("Turnstile rejected:", JSON.stringify(out["error-codes"] || []), out.action || "", out.hostname || "");
        return back(form, "error=captcha");
      }
    } catch (e) {
      console.error("Turnstile siteverify error:", e && e.message);
      return back(form, "error=captcha");
    }
  }

  // 5) Validate the fields and build the email.
  const msg = form.read(posted);
  if (!msg) return back(form, "error=1");

  // 6) Content checks.
  const hard = hardSpamReason(msg);
  if (hard) return dropAsSpam(form, hard, request);
  const soft = softSpamReason(msg);
  if (soft) console.log("Form submission flagged:", form.action, soft);

  // 7) Get a Microsoft Graph app-only token.
  let token;
  try {
    token = await getGraphToken(env);
  } catch (e) {
    console.error("Graph token error:", e && e.message);
    return back(form, "error=mail");
  }

  // 8) Send the message.
  const recipients = (env.MAIL_TO || "").split(",").map((a) => a.trim()).filter(Boolean);
  const payload = {
    message: {
      subject: `${soft ? "[Possible spam] " : ""}${msg.subject}`,
      body: { contentType: "HTML", content: msg.html },
      toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
      replyTo: [{ emailAddress: msg.replyTo }],
    },
    saveToSentItems: false,
  };

  try {
    const resp = await fetch(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env.MAIL_SENDER)}/sendMail`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!resp.ok) {
      const detail = await resp.text();
      console.error("Graph sendMail failed:", resp.status, detail);
      return back(form, "error=mail");
    }
  } catch (e) {
    console.error("sendMail error:", e && e.message);
    return back(form, "error=mail");
  }

  return back(form, "sent=1");
}

async function getGraphToken(env) {
  const body = new URLSearchParams({
    client_id: env.CLIENT_ID,
    client_secret: env.CLIENT_SECRET,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });
  const r = await fetch(`https://login.microsoftonline.com/${env.TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!r.ok) throw new Error(`token ${r.status}: ${await r.text()}`);
  const j = await r.json();
  return j.access_token;
}
