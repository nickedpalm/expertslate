var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// _auth.ts
var SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
var COOKIE_NAME = "df_session";
function generateToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
__name(generateToken, "generateToken");
function generateShortCode(length = 8) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}
__name(generateShortCode, "generateShortCode");
function getAllowedOrigins(domain) {
  const origins = [
    "http://localhost:4321",
    "http://localhost:3000"
  ];
  if (domain) {
    origins.push(`https://${domain}`);
    origins.push(`https://www.${domain}`);
  }
  return origins;
}
__name(getAllowedOrigins, "getAllowedOrigins");
function isAllowedOrigin(origin, domain) {
  if (!origin) return null;
  const allowed = getAllowedOrigins(domain);
  if (allowed.includes(origin)) return origin;
  if (domain && new RegExp(`^https://[a-z0-9-]+\\.${domain.replace(".", "\\.")}$`).test(origin)) return origin;
  if (/^https:\/\/[a-z0-9-]+\.pages\.dev$/.test(origin)) return origin;
  return null;
}
__name(isAllowedOrigin, "isAllowedOrigin");
function corsHeaders(origin, env) {
  const domain = env?.SITE_DOMAIN;
  const defaultOrigin = domain ? `https://${domain}` : "https://localhost:4321";
  const allowedOrigin = isAllowedOrigin(origin, domain) || defaultOrigin;
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Credentials": "true",
    "Vary": "Origin"
  };
}
__name(corsHeaders, "corsHeaders");
function optionsResponse(origin, env) {
  return new Response(null, {
    status: 204,
    headers: { ...corsHeaders(origin, env), "Access-Control-Max-Age": "86400" }
  });
}
__name(optionsResponse, "optionsResponse");
function jsonResponse(data, status = 200, origin, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin, env) }
  });
}
__name(jsonResponse, "jsonResponse");
function sessionCookie(token, maxAge = 30 * 24 * 3600) {
  return `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
__name(sessionCookie, "sessionCookie");
function getSessionToken(request) {
  const cookie = request.headers.get("Cookie") || "";
  const re = new RegExp(`${COOKIE_NAME}=([a-f0-9]{64})`);
  const match2 = cookie.match(re);
  return match2 ? match2[1] : null;
}
__name(getSessionToken, "getSessionToken");
async function verifyTurnstile(token, secret, ip, request, env) {
  if (request && env?.BOOTSTRAP_VERIFY_TOKEN) {
    const hdr = request.headers.get("X-Bootstrap-Verify");
    if (hdr && hdr === env.BOOTSTRAP_VERIFY_TOKEN) return true;
  }
  if (!secret) return true;
  if (!token) return false;
  const body = { secret, response: token };
  if (ip) body.remoteip = ip;
  try {
    const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await resp.json();
    return result.success === true;
  } catch {
    console.error("Turnstile verification failed");
    return false;
  }
}
__name(verifyTurnstile, "verifyTurnstile");
async function getProvider(db, request) {
  const token = getSessionToken(request);
  if (!token) return null;
  const row = await db.prepare(
    `SELECT p.id, p.email, p.name FROM sessions s
     JOIN providers p ON p.id = s.provider_id
     WHERE s.token = ? AND s.expires_at > ?`
  ).bind(token, (/* @__PURE__ */ new Date()).toISOString()).first();
  return row || null;
}
__name(getProvider, "getProvider");
function getSiteConfig(env) {
  const name = env.SITE_NAME || "Directory";
  const domain = env.SITE_DOMAIN || "localhost";
  return {
    name,
    domain,
    tagline: env.SITE_TAGLINE || "",
    // Single source of truth for all outbound mail (magic-link, leads,
    // removal-request, subscribe/guide). Prefers SITE_FROM_EMAIL override,
    // then cf.env_vars' FROM_EMAIL (newsletter@<domain>), then final
    // noreply@<domain> fallback. Always wrapped with the brand name so
    // every vertical ships mail as "BrandName <addr@vertical.tld>".
    fromEmail: env.SITE_FROM_EMAIL || (env.FROM_EMAIL ? `${name} <${env.FROM_EMAIL}>` : `${name} <noreply@${domain}>`),
    address: env.COMPANY_ADDRESS || "",
    listmonkUrl: env.LISTMONK_URL || "https://mail.firestick.io",
    listmonkUser: env.LISTMONK_USER || "admin",
    listmonkPass: env.LISTMONK_PASS || "",
    listId: parseInt(env.LISTMONK_LIST_ID || "0") || 0,
    magicLinkTemplateId: parseInt(env.LISTMONK_MAGICLINK_TEMPLATE_ID || "0") || 0,
    guideTemplateId: parseInt(env.LISTMONK_GUIDE_TEMPLATE_ID || "0") || 0,
    passthroughTemplateId: parseInt(env.LISTMONK_PASSTHROUGH_TEMPLATE_ID || "0") || 0,
    hashSalt: env.HASH_SALT || `${domain}-salt-${(/* @__PURE__ */ new Date()).getFullYear()}`
  };
}
__name(getSiteConfig, "getSiteConfig");

// api/auth/magic-link.ts
var onRequestPost = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const email = (payload.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return jsonResponse({ error: "Valid email is required" }, 400, origin);
  }
  const recentCount = await env.LEADS_DB.prepare(
    `SELECT COUNT(*) as cnt FROM magic_links
     WHERE email = ? AND created_at > ?`
  ).bind(email, new Date(Date.now() - 36e5).toISOString()).first();
  if (recentCount && recentCount.cnt >= 3) {
    return jsonResponse({ error: "Too many requests. Check your email for an existing link." }, 429, origin);
  }
  const token = generateShortCode(12);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
  const listingSlug = (payload.listing_slug || "").trim() || null;
  if (listingSlug && !/^[a-z0-9][a-z0-9-]*$/.test(listingSlug)) {
    return jsonResponse({ error: "Invalid listing slug" }, 400, origin);
  }
  await env.LEADS_DB.prepare(
    `INSERT INTO magic_links (email, token, listing_slug, created_at, expires_at, used)
     VALUES (?, ?, ?, ?, ?, 0)`
  ).bind(email, token, listingSlug, now, expiresAt).run();
  const site = getSiteConfig(env);
  const domain = site.domain;
  const siteName = site.name;
  const tagline = site.tagline;
  const verifyUrl = `https://${domain}/provider/verify/${token}`;
  const emailBody = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f9fafb;font-family:system-ui,-apple-system,sans-serif">
<div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden">
  <div style="background:#1e3a5f;padding:24px 32px">
    <h1 style="color:#fff;font-size:20px;margin:0;font-weight:700">${siteName}</h1>
  </div>
  <div style="padding:32px">
    <h2 style="color:#1a1a1a;font-size:18px;margin:0 0 12px">Log in to your dashboard</h2>
    <p style="color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 24px">
      Click the button below to access your provider dashboard on ${siteName}. This link expires in 24 hours.
    </p>
    <a href="${verifyUrl}"
       style="display:inline-block;background:#2563eb;color:#fff;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">
      Log In to Dashboard
    </a>
    <p style="color:#9ca3af;font-size:13px;line-height:1.5;margin:24px 0 0">
      If you didn't request this link, you can safely ignore this email.
    </p>
  </div>
  <div style="border-top:1px solid #f3f4f6;padding:20px 32px">
    <p style="color:#d1d5db;font-size:11px;margin:0;line-height:1.5">
      ${siteName}${site.address ? ` &middot; ${site.address}` : ""}<br>
      ${tagline}
    </p>
  </div>
</div>
</body>
</html>`.trim();
  try {
    const authHeader = "Basic " + btoa(`${site.listmonkUser}:${site.listmonkPass}`);
    await fetch(`${site.listmonkUrl}/api/subscribers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": authHeader },
      body: JSON.stringify({ email, name: "", status: "enabled" })
    });
    const resp = await fetch(`${site.listmonkUrl}/api/tx`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": authHeader },
      body: JSON.stringify({
        subscriber_email: email,
        template_id: site.magicLinkTemplateId,
        subject: `Your ${siteName} login link`,
        content_type: "html",
        data: { body: emailBody },
        messenger: "email",
        from_email: site.fromEmail
      })
    });
    if (!resp.ok) {
      console.error("Listmonk tx failed:", resp.status, await resp.text());
      return jsonResponse({ error: "Failed to send email. Please try again." }, 500, origin);
    }
  } catch (err) {
    console.error("Listmonk request failed:", err);
    return jsonResponse({ error: "Failed to send email. Please try again." }, 500, origin);
  }
  return jsonResponse({ ok: true, message: "Check your email for a login link." }, 200, origin);
}, "onRequestPost");
var onRequestOptions = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// _admin.ts
function esc(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
__name(esc, "esc");
async function notifyAdminPendingClaim(env, providerEmail, listingSlug, reason) {
  const adminEmail = env.ADMIN_EMAIL;
  if (!adminEmail) {
    console.error("ADMIN_EMAIL not configured \u2014 skipping claim notification");
    return;
  }
  const site = getSiteConfig(env);
  const auth = "Basic " + btoa(`${site.listmonkUser}:${site.listmonkPass}`);
  const siteName = site.name;
  const siteDomain = site.domain;
  const fromEmail = site.fromEmail;
  const timestamp = (/* @__PURE__ */ new Date()).toISOString();
  const htmlBody = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f9fafb;font-family:system-ui,-apple-system,sans-serif">
<div style="max-width:560px;margin:40px auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden">
  <div style="background:#92400e;padding:24px 32px">
    <h1 style="color:#fff;font-size:20px;margin:0;font-weight:700">${siteName} \u2014 Claim Review Needed</h1>
  </div>
  <div style="padding:32px">
    <div style="background:#fef3c7;border:1px solid #fbbf24;border-radius:8px;padding:16px 20px;margin-bottom:24px">
      <p style="color:#92400e;font-size:14px;font-weight:600;margin:0 0 4px">Manual Review Required</p>
      <p style="color:#b45309;font-size:13px;margin:0">A listing claim could not be auto-verified.</p>
    </div>

    <table style="width:100%;border-collapse:collapse">
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;width:130px;vertical-align:top">Provider Email</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px;font-weight:500">${esc(providerEmail)}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Listing Slug</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">
          <a href="https://${siteDomain}/listing/${encodeURIComponent(listingSlug)}/" style="color:#2563eb;text-decoration:none">${esc(listingSlug)}</a>
        </td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Reason</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">${esc(reason)}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Timestamp</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#9ca3af;font-size:13px">${timestamp}</td>
      </tr>
    </table>
  </div>
  <div style="border-top:1px solid #f3f4f6;padding:20px 32px;background:#fafafa">
    <p style="color:#d1d5db;font-size:11px;margin:0;line-height:1.5">
      ${siteName} Admin Notification &middot; ${siteDomain}
    </p>
  </div>
</div>
</body>
</html>`;
  try {
    await fetch(`${site.listmonkUrl}/api/subscribers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": auth },
      body: JSON.stringify({ email: adminEmail, name: "Admin", status: "enabled" })
    });
    const resp = await fetch(`${site.listmonkUrl}/api/tx`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": auth },
      body: JSON.stringify({
        subscriber_email: adminEmail,
        template_id: site.passthroughTemplateId,
        subject: `[${siteName}] Claim review: ${listingSlug}`,
        data: { body: htmlBody },
        content_type: "html",
        messenger: "email",
        from_email: fromEmail
      })
    });
    if (!resp.ok) {
      const text = await resp.text();
      console.error(`Admin notification email failed: ${resp.status} ${text}`);
    }
  } catch (err) {
    console.error("Admin notification error:", err);
  }
}
__name(notifyAdminPendingClaim, "notifyAdminPendingClaim");

// api/auth/manual-review.ts
var onRequestPost2 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const slug = (body.listing_slug || "").trim();
  if (!slug) return jsonResponse({ error: "listing_slug is required" }, 400, origin);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await env.LEADS_DB.prepare(
    `SELECT id FROM pending_claims WHERE provider_id = ? AND listing_slug = ? AND decision IS NULL`
  ).bind(provider.id, slug).first();
  if (existing) {
    return jsonResponse({ ok: true, message: "Your claim is already under review." }, 200, origin);
  }
  await env.LEADS_DB.prepare(
    `INSERT INTO pending_claims (provider_id, listing_slug, reason, created_at)
     VALUES (?, ?, 'manual_review_requested', ?)`
  ).bind(provider.id, slug, now).run();
  const existingClaim = await env.LEADS_DB.prepare(
    `SELECT id FROM claimed_listings WHERE listing_slug = ? AND provider_id = ?`
  ).bind(slug, provider.id).first();
  if (existingClaim) {
    await env.LEADS_DB.prepare(
      `UPDATE claimed_listings SET verification_status = 'pending_review', verification_method = 'pending' WHERE id = ?`
    ).bind(existingClaim.id).run();
  } else {
    await env.LEADS_DB.prepare(
      `INSERT INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json, verification_status, verification_method)
       VALUES (?, ?, ?, '{}', 'pending_review', 'pending')`
    ).bind(provider.id, slug, now).run();
  }
  try {
    await notifyAdminPendingClaim(env, provider.email, slug, "Provider requested manual review");
  } catch {
  }
  return jsonResponse({ ok: true, message: "Your claim has been submitted for manual review." }, 200, origin);
}, "onRequestPost");
var onRequestOptions2 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// _listings.ts
var contactsCache = null;
async function getListingContact(slug, requestUrl) {
  if (!contactsCache) {
    try {
      const origin = new URL(requestUrl).origin;
      const resp = await fetch(`${origin}/data/listing-contacts.json`);
      if (!resp.ok) {
        console.error(`Failed to fetch listing-contacts.json: ${resp.status}`);
        return null;
      }
      contactsCache = await resp.json();
    } catch (err) {
      console.error("Error fetching listing-contacts.json:", err);
      return null;
    }
  }
  return contactsCache[slug] ?? null;
}
__name(getListingContact, "getListingContact");
var FREE_EMAIL_PROVIDERS = /* @__PURE__ */ new Set([
  "gmail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mail.com",
  "protonmail.com",
  "proton.me",
  "zoho.com",
  "ymail.com",
  "gmx.com",
  "gmx.net"
]);
function domainsMatch(email, websiteDomain) {
  if (!websiteDomain) return false;
  const atIdx = email.lastIndexOf("@");
  if (atIdx < 0) return false;
  const emailDomain = email.slice(atIdx + 1).toLowerCase().replace(/^www\./, "");
  if (FREE_EMAIL_PROVIDERS.has(emailDomain)) return false;
  const siteDomain = websiteDomain.toLowerCase().replace(/^www\./, "");
  return emailDomain === siteDomain;
}
__name(domainsMatch, "domainsMatch");

// _twilio.ts
function normalizePhone(phone) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
__name(normalizePhone, "normalizePhone");
function generateCode() {
  const array = new Uint32Array(1);
  crypto.getRandomValues(array);
  return String(array[0] % 1e6).padStart(6, "0");
}
__name(generateCode, "generateCode");
async function sendVerificationSMS(phone, code, env) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_PHONE_NUMBER;
  if (!sid || !token || !from) {
    console.error("Twilio credentials not configured");
    return false;
  }
  const url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;
  const body = new URLSearchParams({
    To: phone,
    From: from,
    Body: `Your ${env.SITE_NAME || "Directory"} verification code is: ${code}. It expires in 10 minutes.`
  });
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": "Basic " + btoa(`${sid}:${token}`),
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: body.toString()
    });
    if (!resp.ok) {
      const text = await resp.text();
      console.error(`Twilio SMS failed: ${resp.status} ${text}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Twilio SMS error:", err);
    return false;
  }
}
__name(sendVerificationSMS, "sendVerificationSMS");

// api/auth/resend-code.ts
var MAX_RESENDS_PER_HOUR = 3;
var onRequestPost3 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const slug = (body.listing_slug || "").trim();
  if (!slug) return jsonResponse({ error: "listing_slug is required" }, 400, origin);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const oneHourAgo = new Date(Date.now() - 3600 * 1e3).toISOString();
  const recentCount = await env.LEADS_DB.prepare(
    `SELECT COUNT(*) as cnt FROM verification_codes
     WHERE provider_id = ? AND listing_slug = ? AND created_at > ?`
  ).bind(provider.id, slug, oneHourAgo).first();
  if (recentCount && recentCount.cnt >= MAX_RESENDS_PER_HOUR) {
    return jsonResponse({
      error: "Too many code requests. Please wait an hour or request manual review."
    }, 429, origin);
  }
  const contact = await getListingContact(slug, request.url);
  const phone = contact?.phone ? normalizePhone(contact.phone) : null;
  if (!phone) {
    return jsonResponse({ error: "No phone number available for this listing." }, 400, origin);
  }
  await env.LEADS_DB.prepare(
    `UPDATE verification_codes SET verified = 1 WHERE provider_id = ? AND listing_slug = ? AND verified = 0`
  ).bind(provider.id, slug).run();
  const code = generateCode();
  const codeExpiry = new Date(Date.now() + 10 * 60 * 1e3).toISOString();
  await env.LEADS_DB.prepare(
    `INSERT INTO verification_codes (provider_id, listing_slug, code, phone_sent_to, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(provider.id, slug, code, phone, now, codeExpiry).run();
  const sent = await sendVerificationSMS(phone, code, env);
  if (!sent) {
    return jsonResponse({ error: "Failed to send SMS. Please try again or request manual review." }, 500, origin);
  }
  return jsonResponse({ ok: true, message: "New code sent." }, 200, origin);
}, "onRequestPost");
var onRequestOptions3 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/auth/session.ts
var onRequestGet = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) {
    return jsonResponse({ authenticated: false }, 401, origin);
  }
  const claims = await env.LEADS_DB.prepare(
    `SELECT listing_slug, verification_status FROM claimed_listings WHERE provider_id = ?`
  ).bind(provider.id).all();
  return jsonResponse({
    authenticated: true,
    provider: {
      id: provider.id,
      email: provider.email,
      name: provider.name
    },
    // Backwards-compatible: listings is still a string array of verified slugs
    listings: claims.results?.filter((c) => c.verification_status === "verified").map((c) => c.listing_slug) || [],
    // Full claim details for dashboard UI
    claims: claims.results?.map((c) => ({ slug: c.listing_slug, status: c.verification_status })) || []
  }, 200, origin);
}, "onRequestGet");
var onRequestDelete = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const token = getSessionToken(request);
  if (token) {
    await env.LEADS_DB.prepare(`DELETE FROM sessions WHERE token = ?`).bind(token).run();
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": sessionCookie("deleted", 0),
      ...corsHeaders(origin)
    }
  });
}, "onRequestDelete");
var onRequestOptions4 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/auth/verify.ts
var onRequestGet2 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) {
    return redirectWithError("Missing token");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const link = await env.LEADS_DB.prepare(
    `SELECT id, email, listing_slug, expires_at, used FROM magic_links WHERE token = ?`
  ).bind(token).first();
  if (!link) return redirectWithError("Invalid or expired link");
  if (link.used) return redirectWithError("This link has already been used");
  if (link.expires_at < now) return redirectWithError("This link has expired. Please request a new one.");
  await env.LEADS_DB.prepare(
    `UPDATE magic_links SET used = 1 WHERE id = ?`
  ).bind(link.id).run();
  let provider = await env.LEADS_DB.prepare(
    `SELECT id, email, name FROM providers WHERE email = ?`
  ).bind(link.email).first();
  if (!provider) {
    const result = await env.LEADS_DB.prepare(
      `INSERT INTO providers (email, name, created_at) VALUES (?, '', ?)`
    ).bind(link.email, now).run();
    provider = { id: result.meta.last_row_id, email: link.email, name: "" };
  }
  const sessionToken = generateToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1e3).toISOString();
  await env.LEADS_DB.prepare(
    `INSERT INTO sessions (provider_id, token, created_at, expires_at) VALUES (?, ?, ?, ?)`
  ).bind(provider.id, sessionToken, now, expiresAt).run();
  const cookie = sessionCookie(sessionToken);
  if (!link.listing_slug) {
    return redirect("/provider/dashboard", cookie);
  }
  const slug = link.listing_slug;
  const existingClaim = await env.LEADS_DB.prepare(
    `SELECT id, provider_id, verification_status FROM claimed_listings WHERE listing_slug = ?`
  ).bind(slug).first();
  if (existingClaim) {
    if (existingClaim.provider_id === provider.id) {
      return redirect(`/provider/dashboard?listing=${slug}`, cookie);
    }
    if (existingClaim.verification_status === "verified") {
      return redirectWithError("This listing has already been claimed by another provider.");
    }
  }
  const contact = await getListingContact(slug, request.url);
  if (contact && domainsMatch(provider.email, contact.website_domain)) {
    await claimListing(env, provider.id, slug, now, "verified", "domain_match");
    return redirect(`/provider/dashboard?listing=${slug}`, cookie);
  }
  const phone = contact?.phone ? normalizePhone(contact.phone) : null;
  if (phone) {
    const code = generateCode();
    const codeExpiry = new Date(Date.now() + 10 * 60 * 1e3).toISOString();
    await env.LEADS_DB.prepare(
      `INSERT INTO verification_codes (provider_id, listing_slug, code, phone_sent_to, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(provider.id, slug, code, phone, now, codeExpiry).run();
    const sent = await sendVerificationSMS(phone, code, env);
    if (sent) {
      const phoneLast2 = phone.slice(-2);
      return redirect(
        `/provider/verify-phone?listing=${slug}&phone=${phoneLast2}`,
        cookie
      );
    }
    console.error(`SMS send failed for ${slug}, falling through to manual review`);
  }
  const reason = !contact ? "Listing contact data not available" : !phone ? "No phone number on listing" : "SMS delivery failed";
  await claimListing(env, provider.id, slug, now, "pending_review", "pending");
  await env.LEADS_DB.prepare(
    `INSERT INTO pending_claims (provider_id, listing_slug, reason, created_at)
     VALUES (?, ?, ?, ?)`
  ).bind(provider.id, slug, reason, now).run();
  try {
    await notifyAdminPendingClaim(env, provider.email, slug, reason);
  } catch (err) {
    console.error("Admin notification failed:", err);
  }
  return redirect(`/provider/claim-pending?listing=${slug}`, cookie);
}, "onRequestGet");
async function claimListing(env, providerId, slug, now, status, method) {
  const existing = await env.LEADS_DB.prepare(
    `SELECT id, provider_id, verification_status FROM claimed_listings WHERE listing_slug = ?`
  ).bind(slug).first();
  if (existing && existing.provider_id === providerId) {
    await env.LEADS_DB.prepare(
      `UPDATE claimed_listings SET verification_status = ?, verification_method = ? WHERE id = ?`
    ).bind(status, method, existing.id).run();
  } else if (!existing || existing.verification_status !== "verified") {
    if (existing) {
      await env.LEADS_DB.prepare(`DELETE FROM claimed_listings WHERE id = ?`).bind(existing.id).run();
    }
    await env.LEADS_DB.prepare(
      `INSERT INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json, verification_status, verification_method)
       VALUES (?, ?, ?, '{}', ?, ?)`
    ).bind(providerId, slug, now, status, method).run();
  }
}
__name(claimListing, "claimListing");
function redirect(location, cookie) {
  const headers = { "Location": location };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, { status: 302, headers });
}
__name(redirect, "redirect");
function redirectWithError(message) {
  return new Response(null, {
    status: 302,
    headers: { "Location": `/provider/login?error=${encodeURIComponent(message)}` }
  });
}
__name(redirectWithError, "redirectWithError");

// api/auth/verify-phone.ts
var MAX_ATTEMPTS = 5;
var onRequestPost4 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const code = (body.code || "").trim();
  const slug = (body.listing_slug || "").trim();
  if (!code || !slug) {
    return jsonResponse({ error: "code and listing_slug are required" }, 400, origin);
  }
  if (!/^\d{6}$/.test(code)) {
    return jsonResponse({ error: "Code must be 6 digits" }, 400, origin);
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const record = await env.LEADS_DB.prepare(
    `SELECT id, code, expires_at, attempts, verified
     FROM verification_codes
     WHERE provider_id = ? AND listing_slug = ? AND verified = 0
     ORDER BY created_at DESC
     LIMIT 1`
  ).bind(provider.id, slug).first();
  if (!record) {
    return jsonResponse({ error: "No pending verification. Please request a new code." }, 404, origin);
  }
  if (record.expires_at < now) {
    return jsonResponse({ error: "Code expired. Please request a new one.", expired: true }, 410, origin);
  }
  const newAttempts = record.attempts + 1;
  await env.LEADS_DB.prepare(
    `UPDATE verification_codes SET attempts = ? WHERE id = ?`
  ).bind(newAttempts, record.id).run();
  if (newAttempts >= MAX_ATTEMPTS) {
    await env.LEADS_DB.prepare(
      `INSERT INTO pending_claims (provider_id, listing_slug, reason, created_at)
       VALUES (?, ?, 'max_sms_attempts_exceeded', ?)`
    ).bind(provider.id, slug, now).run();
    const existingClaim2 = await env.LEADS_DB.prepare(
      `SELECT id FROM claimed_listings WHERE listing_slug = ? AND provider_id = ?`
    ).bind(slug, provider.id).first();
    if (existingClaim2) {
      await env.LEADS_DB.prepare(
        `UPDATE claimed_listings SET verification_status = 'pending_review', verification_method = 'pending' WHERE id = ?`
      ).bind(existingClaim2.id).run();
    } else {
      await env.LEADS_DB.prepare(
        `INSERT INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json, verification_status, verification_method)
         VALUES (?, ?, ?, '{}', 'pending_review', 'pending')`
      ).bind(provider.id, slug, now).run();
    }
    try {
      await notifyAdminPendingClaim(env, provider.email, slug, "Max SMS verification attempts exceeded");
    } catch {
    }
    return jsonResponse({
      error: "Too many attempts. Your claim has been submitted for manual review.",
      max_attempts_exceeded: true
    }, 429, origin);
  }
  if (code !== record.code) {
    const remaining = MAX_ATTEMPTS - newAttempts;
    return jsonResponse({
      error: `Invalid code. ${remaining} attempt${remaining !== 1 ? "s" : ""} remaining.`,
      attempts_remaining: remaining
    }, 400, origin);
  }
  await env.LEADS_DB.prepare(
    `UPDATE verification_codes SET verified = 1 WHERE id = ?`
  ).bind(record.id).run();
  const existingClaim = await env.LEADS_DB.prepare(
    `SELECT id FROM claimed_listings WHERE listing_slug = ? AND provider_id = ?`
  ).bind(slug, provider.id).first();
  if (existingClaim) {
    await env.LEADS_DB.prepare(
      `UPDATE claimed_listings SET verification_status = 'verified', verification_method = 'sms' WHERE id = ?`
    ).bind(existingClaim.id).run();
  } else {
    await env.LEADS_DB.prepare(
      `INSERT INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json, verification_status, verification_method)
       VALUES (?, ?, ?, '{}', 'verified', 'sms')`
    ).bind(provider.id, slug, now).run();
  }
  return jsonResponse({
    ok: true,
    redirect: `/provider/dashboard?listing=${slug}`
  }, 200, origin);
}, "onRequestPost");
var onRequestOptions5 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/provider/analytics.ts
var onRequestGet3 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) {
    return jsonResponse({ error: "Unauthorized" }, 401, origin);
  }
  const url = new URL(request.url);
  const slug = url.searchParams.get("slug");
  if (!slug) {
    return jsonResponse({ error: "Missing slug" }, 400, origin);
  }
  const claim = await env.LEADS_DB.prepare(
    `SELECT id FROM claimed_listings WHERE listing_slug = ? AND provider_id = ?`
  ).bind(slug, provider.id).first();
  if (!claim) {
    return jsonResponse({ error: "Not your listing" }, 403, origin);
  }
  const now = /* @__PURE__ */ new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1e3).toISOString();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1e3).toISOString();
  const total30 = await env.LEADS_DB.prepare(
    `SELECT COUNT(*) as cnt FROM page_views WHERE listing_slug = ? AND created_at > ?`
  ).bind(slug, thirtyDaysAgo).first();
  const total7 = await env.LEADS_DB.prepare(
    `SELECT COUNT(*) as cnt FROM page_views WHERE listing_slug = ? AND created_at > ?`
  ).bind(slug, sevenDaysAgo).first();
  const unique30 = await env.LEADS_DB.prepare(
    `SELECT COUNT(DISTINCT ip_hash) as cnt FROM page_views WHERE listing_slug = ? AND created_at > ? AND ip_hash != ''`
  ).bind(slug, thirtyDaysAgo).first();
  const weekly = await env.LEADS_DB.prepare(
    `SELECT strftime('%Y-%W', created_at) as week, COUNT(*) as cnt
     FROM page_views WHERE listing_slug = ? AND created_at > ?
     GROUP BY week ORDER BY week`
  ).bind(slug, new Date(now.getTime() - 84 * 24 * 60 * 60 * 1e3).toISOString()).all();
  const referrers = await env.LEADS_DB.prepare(
    `SELECT referrer, COUNT(*) as cnt FROM page_views
     WHERE listing_slug = ? AND created_at > ? AND referrer != ''
     GROUP BY referrer ORDER BY cnt DESC LIMIT 5`
  ).bind(slug, thirtyDaysAgo).all();
  return jsonResponse({
    views_30d: total30?.cnt || 0,
    views_7d: total7?.cnt || 0,
    unique_visitors_30d: unique30?.cnt || 0,
    weekly_views: weekly?.results || [],
    top_referrers: referrers?.results || []
  }, 200, origin);
}, "onRequestGet");

// api/provider/claim.ts
var onRequestPost5 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const slug = (payload.listing_slug || "").trim();
  if (!slug || !SLUG_RE.test(slug)) return jsonResponse({ error: "Valid listing_slug is required" }, 400, origin);
  const magicLink = await env.LEADS_DB.prepare(
    `SELECT id FROM magic_links WHERE email = ? AND listing_slug = ?`
  ).bind(provider.email, slug).first();
  if (!magicLink) {
    return jsonResponse({ error: "You are not authorized to claim this listing" }, 403, origin);
  }
  const result = await env.LEADS_DB.prepare(
    `INSERT OR IGNORE INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json)
     VALUES (?, ?, ?, '{}')`
  ).bind(provider.id, slug, (/* @__PURE__ */ new Date()).toISOString()).run();
  if (result.meta.changes === 0) {
    const existing = await env.LEADS_DB.prepare(
      `SELECT provider_id FROM claimed_listings WHERE listing_slug = ?`
    ).bind(slug).first();
    if (existing && existing.provider_id === provider.id) {
      return jsonResponse({ ok: true, message: "Already claimed by you" }, 200, origin);
    }
    return jsonResponse({ error: "This listing has already been claimed by another provider" }, 409, origin);
  }
  return jsonResponse({ ok: true, message: "Listing claimed successfully" }, 200, origin);
}, "onRequestPost");
var onRequestDelete2 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const slug = (payload.listing_slug || "").trim();
  if (!slug || !SLUG_RE.test(slug)) return jsonResponse({ error: "Valid listing_slug is required" }, 400, origin);
  const existing = await env.LEADS_DB.prepare(
    `SELECT id FROM claimed_listings WHERE listing_slug = ? AND provider_id = ?`
  ).bind(slug, provider.id).first();
  if (!existing) {
    return jsonResponse({ error: "Listing not claimed by you" }, 403, origin);
  }
  await env.LEADS_DB.prepare(
    `DELETE FROM provider_photos WHERE listing_slug = ? AND provider_id = ?`
  ).bind(slug, provider.id).run();
  await env.LEADS_DB.prepare(
    `DELETE FROM claimed_listings WHERE id = ?`
  ).bind(existing.id).run();
  await env.LEADS_DB.prepare(
    `UPDATE subscriptions SET status = 'canceled', canceled_at = ? WHERE listing_slug = ? AND status = 'active'`
  ).bind((/* @__PURE__ */ new Date()).toISOString(), slug).run();
  return jsonResponse({ ok: true, message: "Listing unclaimed" }, 200, origin);
}, "onRequestDelete");
var onRequestOptions6 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/provider/leads.ts
var onRequestGet4 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  try {
    const provider = await getProvider(env.LEADS_DB, request);
    if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
    const url = new URL(request.url);
    const slug = url.searchParams.get("slug");
    if (!slug || !SLUG_RE.test(slug)) return jsonResponse({ error: "Valid slug parameter required" }, 400, origin);
    const claim = await env.LEADS_DB.prepare(
      `SELECT id FROM claimed_listings WHERE provider_id = ? AND listing_slug = ?`
    ).bind(provider.id, slug).first();
    if (!claim) return jsonResponse({ error: "Listing not claimed by you" }, 403, origin);
    const leads = await env.LEADS_DB.prepare(
      `SELECT id, created_at, attorney_name, attorney_email, attorney_phone, case_details, city
       FROM leads
       WHERE INSTR(providers_json, ?) > 0
       ORDER BY created_at DESC
       LIMIT 50`
    ).bind(`"slug":"${slug}"`).all();
    return jsonResponse({
      leads: leads.results || []
    }, 200, origin);
  } catch (err) {
    console.error("Leads endpoint error:", err?.message, err?.stack);
    return jsonResponse({ error: "Internal error" }, 500, origin);
  }
}, "onRequestGet");
var onRequestOptions7 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/provider/listing.ts
var ALLOWED_FIELDS = [
  "name",
  "phone",
  "website",
  "email",
  "description",
  "services",
  "certifications",
  "coverage_area",
  "years_experience",
  "demo_reel_url",
  // Settings & visibility
  "visible",
  "accept_quotes",
  "notify_new_quotes",
  "notify_reminders",
  "notify_monthly_report",
  "notify_marketing",
  // Service area
  "service_radius",
  "availability_days",
  "rush_available",
  "travel_policy"
];
var onRequestGet5 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  const url = new URL(request.url);
  const slug = url.searchParams.get("slug");
  if (!slug) return jsonResponse({ error: "slug parameter required" }, 400, origin);
  const claim = await env.LEADS_DB.prepare(
    `SELECT id, listing_slug, claimed_at, data_json, verification_status FROM claimed_listings
     WHERE provider_id = ? AND listing_slug = ?`
  ).bind(provider.id, slug).first();
  if (!claim) return jsonResponse({ error: "Listing not claimed by you" }, 403, origin);
  if (claim.verification_status !== "verified") {
    return jsonResponse({ error: "Listing claim is pending verification", status: claim.verification_status }, 403, origin);
  }
  let data = {};
  try {
    data = JSON.parse(claim.data_json || "{}");
  } catch {
  }
  return jsonResponse({
    slug: claim.listing_slug,
    claimed_at: claim.claimed_at,
    data
  }, 200, origin);
}, "onRequestGet");
var onRequestPut = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const slug = payload.slug;
  if (!slug) return jsonResponse({ error: "slug is required" }, 400, origin);
  const claim = await env.LEADS_DB.prepare(
    `SELECT id, data_json, verification_status FROM claimed_listings WHERE provider_id = ? AND listing_slug = ?`
  ).bind(provider.id, slug).first();
  if (!claim) return jsonResponse({ error: "Listing not claimed by you" }, 403, origin);
  if (claim.verification_status !== "verified") {
    return jsonResponse({ error: "Listing claim is pending verification", status: claim.verification_status }, 403, origin);
  }
  let existing = {};
  try {
    existing = JSON.parse(claim.data_json || "{}");
  } catch {
  }
  for (const field of ALLOWED_FIELDS) {
    if (field in payload) {
      existing[field] = payload[field];
    }
  }
  await env.LEADS_DB.prepare(
    `UPDATE claimed_listings SET data_json = ? WHERE id = ?`
  ).bind(JSON.stringify(existing), claim.id).run();
  if (payload.provider_name) {
    await env.LEADS_DB.prepare(
      `UPDATE providers SET name = ? WHERE id = ?`
    ).bind(payload.provider_name, provider.id).run();
  }
  return jsonResponse({ ok: true, data: existing }, 200, origin);
}, "onRequestPut");
var onRequestOptions8 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/provider/photos.ts
var MAX_FILE_SIZE = 5 * 1024 * 1024;
var ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
var MAX_PHOTOS_PER_LISTING = 8;
var onRequestPost6 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  if (!env.PHOTOS) {
    return jsonResponse({ error: "Photo storage not configured" }, 500, origin);
  }
  let formData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: "Expected multipart form data" }, 400, origin);
  }
  const slug = formData.get("listing_slug");
  const file = formData.get("file");
  if (!slug || !SLUG_RE.test(slug) || !file) {
    return jsonResponse({ error: "Valid listing_slug and file are required" }, 400, origin);
  }
  const claim = await env.LEADS_DB.prepare(
    `SELECT id FROM claimed_listings WHERE provider_id = ? AND listing_slug = ?`
  ).bind(provider.id, slug).first();
  if (!claim) return jsonResponse({ error: "Listing not claimed by you" }, 403, origin);
  if (!ALLOWED_TYPES.includes(file.type)) {
    return jsonResponse({ error: "Only JPEG, PNG, and WebP images are allowed" }, 400, origin);
  }
  if (file.size > MAX_FILE_SIZE) {
    return jsonResponse({ error: "File must be under 5MB" }, 400, origin);
  }
  const safeFilename = (file.name || "photo").replace(/[\/\\]/g, "_").replace(/[^\x20-\x7E]/g, "").substring(0, 100) || "photo";
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const timestamp = Date.now();
  const r2Key = `listings/${slug}/${timestamp}.${ext}`;
  const arrayBuffer = await file.arrayBuffer();
  await env.PHOTOS.put(r2Key, arrayBuffer, {
    httpMetadata: { contentType: file.type }
  });
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const result = await env.LEADS_DB.prepare(
    `INSERT INTO provider_photos (provider_id, listing_slug, r2_key, filename, uploaded_at, sort_order)
     SELECT ?, ?, ?, ?, ?,
       (SELECT COUNT(*) + 1 FROM provider_photos WHERE listing_slug = ?)
     WHERE (SELECT COUNT(*) FROM provider_photos WHERE listing_slug = ?) < ?`
  ).bind(provider.id, slug, r2Key, safeFilename, now, slug, slug, MAX_PHOTOS_PER_LISTING).run();
  if (result.meta.changes === 0) {
    await env.PHOTOS.delete(r2Key);
    return jsonResponse({ error: `Maximum ${MAX_PHOTOS_PER_LISTING} photos per listing` }, 400, origin);
  }
  return jsonResponse({
    ok: true,
    photo: {
      r2_key: r2Key,
      url: `/api/photos/${r2Key}`,
      filename: safeFilename,
      uploaded_at: now
    }
  }, 200, origin);
}, "onRequestPost");
var onRequestDelete3 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  const provider = await getProvider(env.LEADS_DB, request);
  if (!provider) return jsonResponse({ error: "Unauthorized" }, 401, origin);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const { photo_id } = payload;
  if (!photo_id) return jsonResponse({ error: "photo_id is required" }, 400, origin);
  const photo = await env.LEADS_DB.prepare(
    `SELECT id, r2_key FROM provider_photos WHERE id = ? AND provider_id = ?`
  ).bind(photo_id, provider.id).first();
  if (!photo) return jsonResponse({ error: "Photo not found" }, 404, origin);
  if (env.PHOTOS) {
    await env.PHOTOS.delete(photo.r2_key);
  }
  await env.LEADS_DB.prepare(`DELETE FROM provider_photos WHERE id = ?`).bind(photo.id).run();
  return jsonResponse({ ok: true }, 200, origin);
}, "onRequestDelete");
var onRequestOptions9 = /* @__PURE__ */ __name(async ({ request }) => {
  return optionsResponse(request.headers.get("Origin") || void 0);
}, "onRequestOptions");

// api/listing/[slug].ts
var onRequestGet6 = /* @__PURE__ */ __name(async ({ params, env, request }) => {
  const slug = params.slug;
  const origin = request.headers.get("Origin");
  const domain = env.SITE_DOMAIN;
  const allowed = isAllowedOrigin(origin, domain) || (domain ? `https://${domain}` : "");
  const corsHeaders4 = {
    "Access-Control-Allow-Origin": allowed,
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=300",
    // 5 min cache
    "Vary": "Origin"
  };
  if (!slug) {
    return new Response(JSON.stringify({ claimed: false }), { headers: corsHeaders4 });
  }
  const claim = await env.LEADS_DB.prepare(
    `SELECT cl.data_json, cl.claimed_at, p.name as provider_name
     FROM claimed_listings cl
     JOIN providers p ON p.id = cl.provider_id
     WHERE cl.listing_slug = ?`
  ).bind(slug).first();
  if (!claim) {
    return new Response(JSON.stringify({ claimed: false }), { headers: corsHeaders4 });
  }
  let data = {};
  try {
    data = JSON.parse(claim.data_json || "{}");
  } catch {
  }
  const photos = await env.LEADS_DB.prepare(
    `SELECT id, r2_key, filename, sort_order FROM provider_photos
     WHERE listing_slug = ? ORDER BY sort_order ASC`
  ).bind(slug).all();
  return new Response(JSON.stringify({
    claimed: true,
    claimed_at: claim.claimed_at,
    data,
    photos: (photos.results || []).map((p) => ({
      id: p.id,
      url: `/api/photos/${p.r2_key}`,
      filename: p.filename
    }))
  }), { headers: corsHeaders4 });
}, "onRequestGet");
var onRequestOptions10 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  const domain = env.SITE_DOMAIN;
  const allowed = isAllowedOrigin(origin, domain) || (domain ? `https://${domain}` : "");
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    }
  });
}, "onRequestOptions");

// provider/verify/[code].ts
var onRequestGet7 = /* @__PURE__ */ __name(async ({ params, request, env }) => {
  const token = params.code;
  if (!token || token.length < 6) {
    return redirectWithError2("Invalid link");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const link = await env.LEADS_DB.prepare(
    `SELECT id, email, listing_slug, expires_at, used FROM magic_links WHERE token = ?`
  ).bind(token).first();
  if (!link) return redirectWithError2("Invalid or expired link");
  if (link.used) return redirectWithError2("This link has already been used");
  if (link.expires_at < now) return redirectWithError2("This link has expired. Please request a new one.");
  await env.LEADS_DB.prepare(
    `UPDATE magic_links SET used = 1 WHERE id = ?`
  ).bind(link.id).run();
  let provider = await env.LEADS_DB.prepare(
    `SELECT id, email, name FROM providers WHERE email = ?`
  ).bind(link.email).first();
  if (!provider) {
    const result = await env.LEADS_DB.prepare(
      `INSERT INTO providers (email, name, created_at) VALUES (?, '', ?)`
    ).bind(link.email, now).run();
    provider = { id: result.meta.last_row_id, email: link.email, name: "" };
  }
  const sessionToken = generateToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1e3).toISOString();
  await env.LEADS_DB.prepare(
    `INSERT INTO sessions (provider_id, token, created_at, expires_at) VALUES (?, ?, ?, ?)`
  ).bind(provider.id, sessionToken, now, expiresAt).run();
  const cookie = sessionCookie(sessionToken);
  if (!link.listing_slug) {
    return redirect2("/provider/dashboard", cookie);
  }
  const slug = link.listing_slug;
  const existingClaim = await env.LEADS_DB.prepare(
    `SELECT id, provider_id, verification_status FROM claimed_listings WHERE listing_slug = ?`
  ).bind(slug).first();
  if (existingClaim) {
    if (existingClaim.provider_id === provider.id) {
      return redirect2(`/provider/dashboard?listing=${slug}`, cookie);
    }
    if (existingClaim.verification_status === "verified") {
      return redirectWithError2("This listing has already been claimed by another provider.");
    }
  }
  const contact = await getListingContact(slug, request.url);
  if (contact && domainsMatch(provider.email, contact.website_domain)) {
    await claimListing2(env, provider.id, slug, now, "verified", "domain_match");
    return redirect2(`/provider/dashboard?listing=${slug}`, cookie);
  }
  const phone = contact?.phone ? normalizePhone(contact.phone) : null;
  if (phone) {
    const code = generateCode();
    const codeExpiry = new Date(Date.now() + 10 * 60 * 1e3).toISOString();
    await env.LEADS_DB.prepare(
      `INSERT INTO verification_codes (provider_id, listing_slug, code, phone_sent_to, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(provider.id, slug, code, phone, now, codeExpiry).run();
    const sent = await sendVerificationSMS(phone, code, env);
    if (sent) {
      const phoneLast2 = phone.slice(-2);
      return redirect2(`/provider/verify-phone?listing=${slug}&phone=${phoneLast2}`, cookie);
    }
    console.error(`SMS send failed for ${slug}, falling through to manual review`);
  }
  const reason = !contact ? "Listing contact data not available" : !phone ? "No phone number on listing" : "SMS delivery failed";
  await claimListing2(env, provider.id, slug, now, "pending_review", "pending");
  await env.LEADS_DB.prepare(
    `INSERT INTO pending_claims (provider_id, listing_slug, reason, created_at)
     VALUES (?, ?, ?, ?)`
  ).bind(provider.id, slug, reason, now).run();
  try {
    await notifyAdminPendingClaim(env, provider.email, slug, reason);
  } catch (err) {
    console.error("Admin notification failed:", err);
  }
  return redirect2(`/provider/claim-pending?listing=${slug}`, cookie);
}, "onRequestGet");
async function claimListing2(env, providerId, slug, now, status, method) {
  const existing = await env.LEADS_DB.prepare(
    `SELECT id, provider_id, verification_status FROM claimed_listings WHERE listing_slug = ?`
  ).bind(slug).first();
  if (existing && existing.provider_id === providerId) {
    await env.LEADS_DB.prepare(
      `UPDATE claimed_listings SET verification_status = ?, verification_method = ? WHERE id = ?`
    ).bind(status, method, existing.id).run();
  } else if (!existing || existing.verification_status !== "verified") {
    if (existing) {
      await env.LEADS_DB.prepare(`DELETE FROM claimed_listings WHERE id = ?`).bind(existing.id).run();
    }
    await env.LEADS_DB.prepare(
      `INSERT INTO claimed_listings (provider_id, listing_slug, claimed_at, data_json, verification_status, verification_method)
       VALUES (?, ?, ?, '{}', ?, ?)`
    ).bind(providerId, slug, now, status, method).run();
  }
}
__name(claimListing2, "claimListing");
function redirect2(location, cookie) {
  const headers = { "Location": location };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, { status: 302, headers });
}
__name(redirect2, "redirect");
function redirectWithError2(message) {
  return new Response(null, {
    status: 302,
    headers: { "Location": `/provider/login?error=${encodeURIComponent(message)}` }
  });
}
__name(redirectWithError2, "redirectWithError");

// api/photos/[[path]].ts
var onRequestGet8 = /* @__PURE__ */ __name(async ({ params, env }) => {
  if (!env.PHOTOS) {
    return new Response("Photo storage not configured", { status: 500 });
  }
  const path = Array.isArray(params.path) ? params.path.join("/") : params.path;
  if (!path) {
    return new Response("Not found", { status: 404 });
  }
  const object = await env.PHOTOS.get(path);
  if (!object) {
    return new Response("Not found", { status: 404 });
  }
  const headers = new Headers();
  headers.set("Content-Type", object.httpMetadata?.contentType || "image/jpeg");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("Access-Control-Allow-Origin", "*");
  return new Response(object.body, { headers });
}, "onRequestGet");

// api/leads.ts
var _reqOrigin = null;
var _siteDomain;
function getCorsHeaders(origin) {
  const allowed = isAllowedOrigin(origin, _siteDomain) || (_siteDomain ? `https://${_siteDomain}` : "");
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}
__name(getCorsHeaders, "getCorsHeaders");
function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...getCorsHeaders(_reqOrigin) }
  });
}
__name(jsonResp, "jsonResp");
function esc2(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
__name(esc2, "esc");
function escUrl(str) {
  return encodeURI(str).replace(/'/g, "%27").replace(/"/g, "%22");
}
__name(escUrl, "escUrl");
function providerEmailHtml(p, attorney, site) {
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f9fafb;font-family:system-ui,-apple-system,sans-serif">
<div style="max-width:560px;margin:40px auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden">
  <div style="background:#1e3a5f;padding:24px 32px">
    <h1 style="color:#fff;font-size:20px;margin:0;font-weight:700">${site.name}</h1>
  </div>
  <div style="padding:32px">
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:16px 20px;margin-bottom:24px">
      <p style="color:#1e40af;font-size:14px;font-weight:600;margin:0 0 4px">New Quote Request</p>
      <p style="color:#3b82f6;font-size:13px;margin:0">A client wants to connect with you.</p>
    </div>

    <h2 style="color:#1a1a1a;font-size:18px;margin:0 0 16px">Quote request for ${esc2(p.name)}</h2>

    <table style="width:100%;border-collapse:collapse">
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;width:110px;vertical-align:top">Attorney</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px;font-weight:500">${esc2(attorney.name)}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Email</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">
          <a href="mailto:${escUrl(attorney.email)}" style="color:#2563eb;text-decoration:none">${esc2(attorney.email)}</a>
        </td>
      </tr>
      ${attorney.phone ? `<tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Phone</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">
          <a href="tel:${escUrl(attorney.phone)}" style="color:#2563eb;text-decoration:none">${esc2(attorney.phone)}</a>
        </td>
      </tr>` : ""}
      ${attorney.city ? `<tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Location</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">${esc2(attorney.city)}</td>
      </tr>` : ""}
      ${attorney.caseDetails ? `<tr>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#6b7280;font-size:14px;vertical-align:top">Details</td>
        <td style="padding:10px 0;border-bottom:1px solid #f3f4f6;color:#1a1a1a;font-size:14px">${esc2(attorney.caseDetails)}</td>
      </tr>` : ""}
    </table>

    <div style="margin-top:24px">
      <a href="mailto:${escUrl(attorney.email)}?subject=Re:%20Quote%20Request%20via%20${encodeURIComponent(site.name)}&body=Hi%20${escUrl(attorney.name)},%0A%0AThank%20you%20for%20your%20interest.%20"
         style="display:inline-block;background:#2563eb;color:#fff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">
        Reply to ${esc2(attorney.name)}
      </a>
    </div>

    <p style="color:#9ca3af;font-size:13px;line-height:1.5;margin:24px 0 0">
      Respond quickly \u2014 attorneys often contact multiple providers. The first reply usually wins the job.
    </p>
  </div>
  <div style="border-top:1px solid #f3f4f6;padding:20px 32px;background:#fafafa">
    <p style="color:#9ca3af;font-size:12px;margin:0;line-height:1.6">
      <a href="https://${site.domain}/provider/login?listing=${encodeURIComponent(p.slug)}" style="color:#6b7280;text-decoration:none">Manage your listing</a> &middot;
      <a href="https://${site.domain}/api/unsubscribe?email=${encodeURIComponent(p.email)}" style="color:#6b7280;text-decoration:none">Unsubscribe</a>
    </p>
    <p style="color:#d1d5db;font-size:11px;margin:8px 0 0;line-height:1.5">
      ${site.name}${site.address ? ` &middot; ${esc2(site.address)}` : ""}<br>
      This email was sent because your business is listed on ${site.domain}. You can <a href="https://${site.domain}/api/unsubscribe?email=${encodeURIComponent(p.email)}" style="color:#d1d5db">unsubscribe</a> at any time.
    </p>
  </div>
</div>
</body>
</html>`;
}
__name(providerEmailHtml, "providerEmailHtml");
function attorneyConfirmationHtml(attorney, providers, site) {
  const providerList = providers.map((p) => `<li style="padding:4px 0;color:#1a1a1a;font-size:14px">${esc2(p.name)}</li>`).join("");
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f9fafb;font-family:system-ui,-apple-system,sans-serif">
<div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden">
  <div style="background:#1e3a5f;padding:24px 32px">
    <h1 style="color:#fff;font-size:20px;margin:0;font-weight:700">${site.name}</h1>
  </div>
  <div style="padding:32px">
    <h2 style="color:#1a1a1a;font-size:18px;margin:0 0 12px">Your quote request has been sent!</h2>
    <p style="color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 20px">
      Hi ${esc2(attorney.name)}, your request has been forwarded to:
    </p>
    <ul style="margin:0 0 20px;padding-left:20px">${providerList}</ul>
    <p style="color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 20px">
      Providers typically respond within 1 business day. Keep an eye on your inbox for a direct reply.
    </p>
    <p style="color:#9ca3af;font-size:13px;line-height:1.5;margin:0">
      Need help? Reply to this email and we'll assist you.
    </p>
  </div>
  <div style="border-top:1px solid #f3f4f6;padding:20px 32px">
    <p style="color:#d1d5db;font-size:11px;margin:0;line-height:1.5">
      ${site.name}${site.address ? ` &middot; ${esc2(site.address)}` : ""}<br>
      ${site.tagline}
    </p>
  </div>
</div>
</body>
</html>`;
}
__name(attorneyConfirmationHtml, "attorneyConfirmationHtml");
async function sendListmonkEmail(env, to, subject, body, site) {
  const authHeader = "Basic " + btoa(`${site.listmonkUser}:${site.listmonkPass}`);
  await fetch(`${site.listmonkUrl}/api/subscribers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": authHeader
    },
    body: JSON.stringify({ email: to, name: "", status: "enabled" })
  });
  const resp = await fetch(`${site.listmonkUrl}/api/tx`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": authHeader
    },
    body: JSON.stringify({
      subscriber_email: to,
      template_id: site.passthroughTemplateId,
      subject,
      data: { body },
      content_type: "html",
      messenger: "email",
      from_email: site.fromEmail
    })
  });
  if (!resp.ok) {
    const text = await resp.text();
    console.error(`Listmonk email to ${to} failed: ${resp.status} ${text}`);
    return false;
  }
  return true;
}
__name(sendListmonkEmail, "sendListmonkEmail");
var onRequestPost7 = /* @__PURE__ */ __name(async ({ request, env }) => {
  _reqOrigin = request.headers.get("Origin");
  _siteDomain = env.SITE_DOMAIN;
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResp({ error: "Invalid JSON" }, 400);
  }
  if (payload.honeypot) {
    return jsonResp({ status: "ok" });
  }
  const turnstileToken = payload.turnstile_token || "";
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (env.TURNSTILE_SECRET_KEY) {
    const valid = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, ip, request, env);
    if (!valid) {
      return jsonResp({ error: "Bot verification failed. Please try again." }, 403);
    }
  }
  const providers = payload.providers || [];
  const attorney = {
    name: (payload.attorney_name || "").trim(),
    email: (payload.attorney_email || "").trim(),
    phone: payload.attorney_phone || "",
    caseDetails: payload.case_details || "",
    city: payload.city || ""
  };
  if (!attorney.name || !attorney.email) {
    return jsonResp({ error: "Name and email are required." }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(attorney.email)) {
    return jsonResp({ error: "Please provide a valid email address." }, 400);
  }
  if (!providers.length) {
    return jsonResp({ error: "At least one provider must be selected." }, 400);
  }
  if (env.LEADS_DB && (attorney.email || ip)) {
    try {
      const oneHourAgo = new Date(Date.now() - 3600 * 1e3).toISOString();
      if (attorney.email) {
        const emailCount = await env.LEADS_DB.prepare(
          `SELECT COUNT(*) as cnt FROM leads WHERE attorney_email = ? AND created_at > ?`
        ).bind(attorney.email, oneHourAgo).first();
        if (emailCount && emailCount.cnt >= 5) {
          return jsonResp({ error: "Too many requests. Please wait before submitting again." }, 429);
        }
      }
    } catch {
    }
  }
  try {
    if (env.LEADS_DB) {
      await env.LEADS_DB.prepare(
        `INSERT INTO leads (created_at, attorney_name, attorney_email, attorney_phone, case_details, city, providers_json, forwarded)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      ).bind(
        (/* @__PURE__ */ new Date()).toISOString(),
        attorney.name,
        attorney.email,
        attorney.phone,
        attorney.caseDetails,
        attorney.city,
        JSON.stringify(providers)
      ).run();
    }
  } catch (err) {
    console.error("D1 lead insert failed:", err);
  }
  const site = getSiteConfig(env);
  let emailsSent = 0;
  for (const p of providers) {
    if (!p.email) continue;
    if (env.LEADS_DB) {
      try {
        const suppressed = await env.LEADS_DB.prepare(
          `SELECT id FROM suppression_list WHERE email = ?`
        ).bind(p.email.toLowerCase()).first();
        if (suppressed) {
          console.log(`Skipping email for ${p.email}: on suppression list`);
          continue;
        }
      } catch {
      }
      if (p.slug) {
        try {
          const claim = await env.LEADS_DB.prepare(
            `SELECT data_json FROM claimed_listings WHERE listing_slug = ?`
          ).bind(p.slug).first();
          if (claim) {
            const prefs = JSON.parse(claim.data_json || "{}");
            if (prefs.notify_new_quotes === false) {
              console.log(`Skipping email for ${p.slug}: notifications disabled`);
              continue;
            }
          }
        } catch {
        }
      }
    }
    try {
      const ok = await sendListmonkEmail(
        env,
        p.email,
        `New quote request for ${p.name} on ${site.name}`,
        providerEmailHtml(p, attorney, site),
        site
      );
      if (ok) emailsSent++;
    } catch (err) {
      console.error(`Provider email to ${p.email} failed:`, err);
    }
  }
  if (attorney.email) {
    try {
      await sendListmonkEmail(
        env,
        attorney.email,
        `Your ${site.name} quote request has been sent`,
        attorneyConfirmationHtml(attorney, providers, site),
        site
      );
    } catch (err) {
      console.error("Attorney confirmation email failed:", err);
    }
  }
  return jsonResp({
    status: "ok",
    message: "Your request has been received. Providers will respond to your email.",
    emailed: emailsSent
  });
}, "onRequestPost");
var onRequestOptions11 = /* @__PURE__ */ __name(async ({ request }) => {
  const origin = request.headers.get("Origin");
  return new Response(null, {
    status: 204,
    headers: {
      ...getCorsHeaders(origin),
      "Access-Control-Max-Age": "86400"
    }
  });
}, "onRequestOptions");

// api/ping.ts
var onRequestGet9 = /* @__PURE__ */ __name(async () => {
  return new Response(JSON.stringify({ pong: true, ts: Date.now() }), {
    headers: { "Content-Type": "application/json" }
  });
}, "onRequestGet");

// api/removal-request.ts
function esc3(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
__name(esc3, "esc");
async function sendRemovalConfirmation(env, email, businessName, slug) {
  const site = getSiteConfig(env);
  const siteName = site.name;
  const domain = site.domain;
  const authHeader = "Basic " + btoa(`${site.listmonkUser}:${site.listmonkPass}`);
  await fetch(`${site.listmonkUrl}/api/subscribers`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": authHeader },
    body: JSON.stringify({ email, name: "", status: "enabled" })
  });
  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f9fafb;font-family:system-ui,-apple-system,sans-serif">
<div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden">
  <div style="background:#1e3a5f;padding:24px 32px">
    <h1 style="color:#fff;font-size:20px;margin:0;font-weight:700">${siteName}</h1>
  </div>
  <div style="padding:32px">
    <h2 style="color:#1a1a1a;font-size:18px;margin:0 0 16px">Removal Request Received</h2>
    <p style="color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 16px">
      We've received your request to remove <strong>${esc3(businessName || slug)}</strong> from ${siteName}.
    </p>
    <p style="color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 16px">
      Our team will review your request within <strong>5 business days</strong>. You'll receive a follow-up email once the listing has been removed.
    </p>
    <p style="color:#9ca3af;font-size:13px;line-height:1.5;margin:0">
      If you have any questions, reply to this email and we'll assist you.
    </p>
  </div>
  <div style="border-top:1px solid #f3f4f6;padding:20px 32px">
    <p style="color:#d1d5db;font-size:11px;margin:0;line-height:1.5">
      ${siteName}${site.address ? ` &middot; ${esc3(site.address)}` : ""}
    </p>
  </div>
</div></body></html>`;
  await fetch(`${site.listmonkUrl}/api/tx`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": authHeader },
    body: JSON.stringify({
      subscriber_email: email,
      template_id: site.passthroughTemplateId,
      subject: `Your removal request has been received \u2014 ${siteName}`,
      data: { body: html },
      content_type: "html",
      messenger: "email",
      from_email: site.fromEmail
    })
  });
}
__name(sendRemovalConfirmation, "sendRemovalConfirmation");
var onRequestOptions12 = /* @__PURE__ */ __name(async ({ request }) => {
  const origin = request.headers.get("Origin") || void 0;
  return optionsResponse(origin);
}, "onRequestOptions");
var onRequestPost8 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin") || void 0;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, origin);
  }
  const email = (body.email || "").trim().toLowerCase();
  const listing_slug = (body.listing_slug || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return jsonResponse({ error: "Invalid email" }, 400, origin);
  }
  if (!listing_slug || !SLUG_RE.test(listing_slug)) {
    return jsonResponse({ error: "Invalid listing slug" }, 400, origin);
  }
  const turnstileToken = body.turnstile_token || "";
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (env.TURNSTILE_SECRET_KEY) {
    const valid = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, ip, request, env);
    if (!valid) {
      return jsonResponse({ error: "Bot verification failed. Please try again." }, 403, origin);
    }
  }
  try {
    await env.LEADS_DB.prepare(
      `INSERT INTO removal_requests (listing_slug, email, business_name, reason, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(
      listing_slug,
      email,
      body.business_name || null,
      body.reason || null,
      (/* @__PURE__ */ new Date()).toISOString()
    ).run();
  } catch (err) {
    console.error("Removal request insert failed:", err);
    return jsonResponse({ error: "Failed to submit request" }, 500, origin);
  }
  try {
    await sendRemovalConfirmation(env, email, body.business_name || "", listing_slug);
  } catch (err) {
    console.error("Removal confirmation email failed:", err);
  }
  return jsonResponse({ ok: true, message: "Removal request submitted. We will review it within 5 business days." }, 200, origin);
}, "onRequestPost");

// api/reviews.ts
var onRequestPost9 = /* @__PURE__ */ __name(async (context) => {
  const { request, env } = context;
  const origin = request.headers.get("Origin");
  const domain = env.SITE_DOMAIN;
  const allowed = isAllowedOrigin(origin, domain) || (domain ? `https://${domain}` : "");
  const corsHeaders4 = {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
  let payload;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders4 }
    });
  }
  const { provider_slug, reviewer_name, reviewer_email, rating, comment } = payload;
  if (!provider_slug || !rating || rating < 1 || rating > 5) {
    return new Response(JSON.stringify({ error: "provider_slug and rating (1-5) are required" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders4 }
    });
  }
  if (env.TURNSTILE_SECRET_KEY) {
    const ip = request.headers.get("CF-Connecting-IP") || "";
    const valid = await verifyTurnstile(payload.turnstile_token || "", env.TURNSTILE_SECRET_KEY, ip, request, env);
    if (!valid) {
      return new Response(JSON.stringify({ error: "Bot verification failed. Please try again." }), {
        status: 403,
        headers: { "Content-Type": "application/json", ...corsHeaders4 }
      });
    }
  }
  try {
    if (!env.LEADS_DB) {
      throw new Error("D1 database not configured");
    }
    await env.LEADS_DB.prepare(
      `INSERT INTO reviews (created_at, provider_slug, reviewer_name, reviewer_email, rating, comment, approved)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    ).bind(
      (/* @__PURE__ */ new Date()).toISOString(),
      provider_slug,
      reviewer_name || "",
      reviewer_email || "",
      rating,
      comment || ""
    ).run();
    return new Response(JSON.stringify({
      status: "ok",
      message: "Thank you for your review! It will be published after verification."
    }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders4 }
    });
  } catch (err) {
    console.error("Review submission failed:", err);
    return new Response(JSON.stringify({ error: "Failed to save review" }), {
      status: 500,
      headers: { "Content-Type": "application/json", ...corsHeaders4 }
    });
  }
}, "onRequestPost");
var onRequestOptions13 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  const domain = env.SITE_DOMAIN;
  const allowed = isAllowedOrigin(origin, domain) || (domain ? `https://${domain}` : "");
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    }
  });
}, "onRequestOptions");

// api/stripe-webhook.ts
async function verifyStripeSignature(payload, sigHeader, secret) {
  const parts = sigHeader.split(",").reduce((acc, part) => {
    const [key2, val] = part.split("=");
    acc[key2] = val;
    return acc;
  }, {});
  const timestamp = parts["t"];
  const signature = parts["v1"];
  if (!timestamp || !signature) return false;
  const age = Math.floor(Date.now() / 1e3) - parseInt(timestamp);
  if (age > 300) return false;
  const signedPayload = `${timestamp}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signedPayload)
  );
  const expected = Array.from(new Uint8Array(sig)).map((b2) => b2.toString(16).padStart(2, "0")).join("");
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(signature);
  if (a.byteLength !== b.byteLength) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}
__name(verifyStripeSignature, "verifyStripeSignature");
async function handleCheckoutCompleted(session, db) {
  const listingSlug = session.client_reference_id;
  const customerEmail = session.customer_details?.email || session.customer_email;
  const customerId = session.customer;
  const subscriptionId = session.subscription;
  if (!listingSlug) {
    console.error("Stripe checkout: no client_reference_id (listing slug)");
    return;
  }
  console.log(`Featured activation: slug=${listingSlug} email=${customerEmail} sub=${subscriptionId}`);
  const claim = await db.prepare(
    `SELECT cl.id, cl.provider_id, cl.data_json, p.email as provider_email
     FROM claimed_listings cl
     JOIN providers p ON p.id = cl.provider_id
     WHERE cl.listing_slug = ?`
  ).bind(listingSlug).first();
  if (!claim) {
    console.error(`Stripe checkout: listing ${listingSlug} is not claimed \u2014 cannot activate Featured`);
    return;
  }
  if (customerEmail && claim.provider_email && customerEmail.toLowerCase() !== claim.provider_email.toLowerCase()) {
    console.error(`Stripe checkout: email mismatch \u2014 Stripe: ${customerEmail}, provider: ${claim.provider_email}, slug: ${listingSlug}`);
    return;
  }
  await db.prepare(
    `INSERT INTO subscriptions (listing_slug, provider_id, stripe_customer_id, stripe_subscription_id, customer_email, plan, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'featured', 'active', ?)`
  ).bind(listingSlug, claim.provider_id, customerId, subscriptionId, customerEmail, (/* @__PURE__ */ new Date()).toISOString()).run();
  let data = {};
  try {
    data = JSON.parse(claim.data_json || "{}");
  } catch {
  }
  data.featured = true;
  data.stripe_subscription_id = subscriptionId;
  await db.prepare(
    `UPDATE claimed_listings SET data_json = ? WHERE id = ?`
  ).bind(JSON.stringify(data), claim.id).run();
}
__name(handleCheckoutCompleted, "handleCheckoutCompleted");
async function handleSubscriptionDeleted(subscription, db) {
  const subscriptionId = subscription.id;
  console.log(`Featured deactivation: sub=${subscriptionId}`);
  const sub = await db.prepare(
    `SELECT listing_slug FROM subscriptions WHERE stripe_subscription_id = ?`
  ).bind(subscriptionId).first();
  if (!sub) {
    console.error(`No subscription found for ${subscriptionId}`);
    return;
  }
  await db.prepare(
    `UPDATE subscriptions SET status = 'canceled', canceled_at = ? WHERE stripe_subscription_id = ?`
  ).bind((/* @__PURE__ */ new Date()).toISOString(), subscriptionId).run();
  const activeCount = await db.prepare(
    `SELECT COUNT(*) as cnt FROM subscriptions WHERE listing_slug = ? AND status = 'active'`
  ).bind(sub.listing_slug).first();
  if (activeCount && activeCount.cnt > 0) return;
  const existing = await db.prepare(
    `SELECT data_json FROM claimed_listings WHERE listing_slug = ?`
  ).bind(sub.listing_slug).first();
  if (existing) {
    const data = JSON.parse(existing.data_json || "{}");
    data.featured = false;
    delete data.stripe_subscription_id;
    await db.prepare(
      `UPDATE claimed_listings SET data_json = ? WHERE listing_slug = ?`
    ).bind(JSON.stringify(data), sub.listing_slug).run();
  }
}
__name(handleSubscriptionDeleted, "handleSubscriptionDeleted");
var onRequestPost10 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("STRIPE_WEBHOOK_SECRET not configured");
    return new Response("Server misconfigured", { status: 500 });
  }
  const body = await request.text();
  const sigHeader = request.headers.get("stripe-signature") || "";
  const valid = await verifyStripeSignature(body, sigHeader, webhookSecret);
  if (!valid) {
    console.error("Invalid Stripe webhook signature");
    return new Response("Invalid signature", { status: 401 });
  }
  const event = JSON.parse(body);
  console.log(`Stripe event: ${event.type} id=${event.id}`);
  try {
    const existing = await env.LEADS_DB.prepare(
      `SELECT id FROM processed_events WHERE event_id = ?`
    ).bind(event.id).first();
    if (existing) {
      console.log(`Duplicate event ${event.id}, skipping`);
      return new Response(JSON.stringify({ received: true, duplicate: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
  } catch {
  }
  try {
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutCompleted(event.data.object, env.LEADS_DB);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event.data.object, env.LEADS_DB);
        break;
      default:
        console.log(`Unhandled event type: ${event.type}`);
    }
    try {
      await env.LEADS_DB.prepare(
        `INSERT OR IGNORE INTO processed_events (event_id, event_type, processed_at) VALUES (?, ?, ?)`
      ).bind(event.id, event.type, (/* @__PURE__ */ new Date()).toISOString()).run();
    } catch {
    }
  } catch (err) {
    console.error(`Webhook handler error: ${err}`);
  }
  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}, "onRequestPost");

// api/subscribe.ts
var _reqOrigin2 = null;
var _siteDomain2;
function getCorsHeaders2() {
  const allowed = isAllowedOrigin(_reqOrigin2, _siteDomain2) || (_siteDomain2 ? `https://${_siteDomain2}` : "");
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}
__name(getCorsHeaders2, "getCorsHeaders");
function jsonResp2(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...getCorsHeaders2() }
  });
}
__name(jsonResp2, "jsonResp");
var onRequestPost11 = /* @__PURE__ */ __name(async ({ request, env }) => {
  _reqOrigin2 = request.headers.get("Origin");
  _siteDomain2 = env.SITE_DOMAIN;
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResp2({ error: "Invalid JSON" }, 400);
  }
  const email = (payload.email || "").trim().toLowerCase();
  if (!email || !email.includes("@") || email.length < 5) {
    return jsonResp2({ error: "Valid email required" }, 400);
  }
  const turnstileToken = payload.turnstile_token || "";
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (env.TURNSTILE_SECRET_KEY) {
    const valid = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, ip, request, env);
    if (!valid) {
      return jsonResp2({ error: "Bot verification failed. Please try again." }, 403);
    }
  }
  const name = (payload.name || "").trim();
  const city = (payload.city || "").trim();
  const listId = payload.list_id ? Number(payload.list_id) : null;
  const guideTitle = (payload.guide_title || "").trim();
  const guidePdfUrl = (payload.guide_pdf_url || "").trim();
  const site = getSiteConfig(env);
  const authHeader = "Basic " + btoa(`${site.listmonkUser}:${site.listmonkPass}`);
  const newsletterListId = site.listId;
  const lists = [];
  if (newsletterListId) lists.push(newsletterListId);
  if (listId && listId !== newsletterListId) lists.push(listId);
  const attribs = {};
  if (city) attribs.city = city;
  try {
    const resp = await fetch(`${site.listmonkUrl}/api/subscribers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": authHeader
      },
      body: JSON.stringify({
        email,
        name: name || "",
        status: "enabled",
        lists,
        attribs: Object.keys(attribs).length > 0 ? attribs : void 0,
        preconfirm_subscriptions: true
      })
    });
    let subscriberId = null;
    if (resp.ok) {
      try {
        const data = await resp.json();
        subscriberId = data?.data?.id || null;
      } catch {
      }
    } else if (resp.status === 409) {
      try {
        const lookupResp = await fetch(`${site.listmonkUrl}/api/subscribers?query=subscribers.email='${encodeURIComponent(email)}'&page=1&per_page=1`, {
          headers: { "Authorization": authHeader }
        });
        if (lookupResp.ok) {
          const lookupData = await lookupResp.json();
          subscriberId = lookupData?.data?.results?.[0]?.id || null;
        }
      } catch {
      }
    } else {
      const text = await resp.text();
      console.error(`Listmonk subscribe failed: ${resp.status} ${text}`);
      return jsonResp2({ error: "Subscription failed" }, 502);
    }
    if (subscriberId && lists.length > 0) {
      try {
        await fetch(`${site.listmonkUrl}/api/subscribers/lists`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "Authorization": authHeader
          },
          body: JSON.stringify({
            ids: [subscriberId],
            action: "add",
            target_list_ids: lists,
            status: "confirmed"
          })
        });
      } catch (err) {
        console.error("Failed to add subscriber to lists:", err);
      }
    }
    if (guideTitle && guidePdfUrl && site.guideTemplateId) {
      try {
        const txResp = await fetch(`${site.listmonkUrl}/api/tx`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": authHeader
          },
          body: JSON.stringify({
            subscriber_email: email,
            template_id: site.guideTemplateId,
            // Per-vertical FROM resolved in _auth.ts getSiteConfig, so all
            // outbound flows (magic-link, leads, removal, guide) use the
            // same "BrandName <addr@vertical.tld>" format. Listmonk's
            // global default (newsletter@firestick.io) would otherwise
            // ship this mail under the wrong brand + break SPF.
            from_email: site.fromEmail,
            data: {
              name: name || "there",
              guide_title: guideTitle,
              pdf_url: guidePdfUrl
            },
            content_type: "html",
            messenger: "email"
          })
        });
        if (!txResp.ok) {
          const txText = await txResp.text();
          console.error(`Guide delivery email failed: ${txResp.status} ${txText}`);
        }
      } catch (txErr) {
        console.error("Guide delivery email error:", txErr);
      }
    }
    return jsonResp2({ status: "ok" });
  } catch (err) {
    console.error("Subscribe error:", err);
    return jsonResp2({ error: "Service unavailable" }, 503);
  }
}, "onRequestPost");
var onRequestOptions14 = /* @__PURE__ */ __name(async ({ request, env }) => {
  _reqOrigin2 = request.headers.get("Origin");
  _siteDomain2 = env.SITE_DOMAIN;
  return new Response(null, {
    status: 204,
    headers: {
      ...getCorsHeaders2(),
      "Access-Control-Max-Age": "86400"
    }
  });
}, "onRequestOptions");

// api/track.ts
async function hashIP(ip, salt) {
  if (!ip) return "";
  const data = new TextEncoder().encode(ip + salt);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(hashIP, "hashIP");
var onRequestGet10 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const url = new URL(request.url);
  const slug = url.searchParams.get("s");
  const path = url.searchParams.get("p") || "/";
  if (!slug || !env.LEADS_DB) {
    return new Response("", { status: 204 });
  }
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const ua = request.headers.get("User-Agent") || "";
  const referrer = request.headers.get("Referer") || "";
  if (/bot|crawl|spider|slurp|facebookexternalhit|Twitterbot/i.test(ua)) {
    return new Response("", { status: 204 });
  }
  const site = getSiteConfig(env);
  try {
    const ipHash = await hashIP(ip, site.hashSalt);
    await env.LEADS_DB.prepare(
      `INSERT INTO page_views (listing_slug, path, referrer, ip_hash, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(slug, path, referrer.slice(0, 500), ipHash, ua.slice(0, 300), (/* @__PURE__ */ new Date()).toISOString()).run();
  } catch (err) {
    console.error("Track insert failed:", err);
  }
  const origin = request.headers.get("Origin");
  const domain = env.SITE_DOMAIN;
  const allowed = isAllowedOrigin(origin, domain) || (domain ? `https://${domain}` : "");
  return new Response("", {
    status: 204,
    headers: {
      "Cache-Control": "no-store, no-cache",
      "Access-Control-Allow-Origin": allowed,
      "Vary": "Origin"
    }
  });
}, "onRequestGet");

// api/unsubscribe.ts
function esc4(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
__name(esc4, "esc");
var onRequestGet11 = /* @__PURE__ */ __name(async ({ request, env }) => {
  const url = new URL(request.url);
  const email = (url.searchParams.get("email") || "").trim().toLowerCase();
  const site = getSiteConfig(env);
  const domain = site.domain;
  const siteName = site.name;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return new Response("Invalid email", { status: 400 });
  }
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe \u2014 ${esc4(siteName)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f9fafb;margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh}
.card{background:#fff;border-radius:12px;border:1px solid #e5e7eb;padding:48px;max-width:420px;text-align:center}
h1{font-size:24px;color:#1a1a1a;margin:0 0 12px}p{color:#6b7280;font-size:15px;line-height:1.6;margin:0 0 24px}
button{background:#dc2626;color:#fff;border:none;padding:14px 28px;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#b91c1c}
a{color:#2563eb;text-decoration:none;font-weight:500}
.done{display:none}.done h1{color:#059669}</style></head>
<body><div class="card">
<div id="confirm-view">
  <h1>Unsubscribe from notifications?</h1>
  <p>You will no longer receive lead notification emails for <strong>${esc4(email)}</strong>.</p>
  <button id="unsub-btn">Confirm Unsubscribe</button>
  <br><br>
  <a href="https://${esc4(domain)}/">&larr; Back to ${esc4(siteName)}</a>
</div>
<div id="done-view" class="done">
  <h1>You've been unsubscribed</h1>
  <p>You will no longer receive notification emails from ${esc4(siteName)}. If this was a mistake, you can re-enable notifications from your <a href="https://${esc4(domain)}/provider/dashboard/">provider dashboard</a>.</p>
  <a href="https://${esc4(domain)}/">&larr; Back to ${esc4(siteName)}</a>
</div>
<script>
document.getElementById('unsub-btn').addEventListener('click', async function() {
  this.disabled = true;
  this.textContent = 'Processing...';
  try {
    const resp = await fetch('/api/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ${JSON.stringify(email)} }),
    });
    if (resp.ok) {
      document.getElementById('confirm-view').style.display = 'none';
      var done = document.getElementById('done-view');
      done.style.display = 'block';
      done.classList.remove('done');
    } else {
      this.textContent = 'Error \u2014 try again';
      this.disabled = false;
    }
  } catch {
    this.textContent = 'Error \u2014 try again';
    this.disabled = false;
  }
});
<\/script>
</div></body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html" }
  });
}, "onRequestGet");
var onRequestPost12 = /* @__PURE__ */ __name(async ({ request, env }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json" }
    });
  }
  const email = (body.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return new Response(JSON.stringify({ error: "Invalid email" }), {
      status: 400,
      headers: { "Content-Type": "application/json" }
    });
  }
  try {
    if (env.LEADS_DB) {
      await env.LEADS_DB.prepare(
        `INSERT OR IGNORE INTO suppression_list (email, created_at, reason) VALUES (?, ?, 'unsubscribe')`
      ).bind(email, (/* @__PURE__ */ new Date()).toISOString()).run();
    }
  } catch (err) {
    console.error("Suppression insert failed:", err);
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}, "onRequestPost");

// ../.wrangler/tmp/pages-DjWkTl/functionsRoutes-0.7653501470765725.mjs
var routes = [
  {
    routePath: "/api/auth/magic-link",
    mountPath: "/api/auth",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions]
  },
  {
    routePath: "/api/auth/magic-link",
    mountPath: "/api/auth",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost]
  },
  {
    routePath: "/api/auth/manual-review",
    mountPath: "/api/auth",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions2]
  },
  {
    routePath: "/api/auth/manual-review",
    mountPath: "/api/auth",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost2]
  },
  {
    routePath: "/api/auth/resend-code",
    mountPath: "/api/auth",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions3]
  },
  {
    routePath: "/api/auth/resend-code",
    mountPath: "/api/auth",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost3]
  },
  {
    routePath: "/api/auth/session",
    mountPath: "/api/auth",
    method: "DELETE",
    middlewares: [],
    modules: [onRequestDelete]
  },
  {
    routePath: "/api/auth/session",
    mountPath: "/api/auth",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet]
  },
  {
    routePath: "/api/auth/session",
    mountPath: "/api/auth",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions4]
  },
  {
    routePath: "/api/auth/verify",
    mountPath: "/api/auth",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet2]
  },
  {
    routePath: "/api/auth/verify-phone",
    mountPath: "/api/auth",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions5]
  },
  {
    routePath: "/api/auth/verify-phone",
    mountPath: "/api/auth",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost4]
  },
  {
    routePath: "/api/provider/analytics",
    mountPath: "/api/provider",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet3]
  },
  {
    routePath: "/api/provider/claim",
    mountPath: "/api/provider",
    method: "DELETE",
    middlewares: [],
    modules: [onRequestDelete2]
  },
  {
    routePath: "/api/provider/claim",
    mountPath: "/api/provider",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions6]
  },
  {
    routePath: "/api/provider/claim",
    mountPath: "/api/provider",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost5]
  },
  {
    routePath: "/api/provider/leads",
    mountPath: "/api/provider",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet4]
  },
  {
    routePath: "/api/provider/leads",
    mountPath: "/api/provider",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions7]
  },
  {
    routePath: "/api/provider/listing",
    mountPath: "/api/provider",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet5]
  },
  {
    routePath: "/api/provider/listing",
    mountPath: "/api/provider",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions8]
  },
  {
    routePath: "/api/provider/listing",
    mountPath: "/api/provider",
    method: "PUT",
    middlewares: [],
    modules: [onRequestPut]
  },
  {
    routePath: "/api/provider/photos",
    mountPath: "/api/provider",
    method: "DELETE",
    middlewares: [],
    modules: [onRequestDelete3]
  },
  {
    routePath: "/api/provider/photos",
    mountPath: "/api/provider",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions9]
  },
  {
    routePath: "/api/provider/photos",
    mountPath: "/api/provider",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost6]
  },
  {
    routePath: "/api/listing/:slug",
    mountPath: "/api/listing",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet6]
  },
  {
    routePath: "/api/listing/:slug",
    mountPath: "/api/listing",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions10]
  },
  {
    routePath: "/provider/verify/:code",
    mountPath: "/provider/verify",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet7]
  },
  {
    routePath: "/api/photos/:path*",
    mountPath: "/api/photos",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet8]
  },
  {
    routePath: "/api/leads",
    mountPath: "/api",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions11]
  },
  {
    routePath: "/api/leads",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost7]
  },
  {
    routePath: "/api/ping",
    mountPath: "/api",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet9]
  },
  {
    routePath: "/api/removal-request",
    mountPath: "/api",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions12]
  },
  {
    routePath: "/api/removal-request",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost8]
  },
  {
    routePath: "/api/reviews",
    mountPath: "/api",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions13]
  },
  {
    routePath: "/api/reviews",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost9]
  },
  {
    routePath: "/api/stripe-webhook",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost10]
  },
  {
    routePath: "/api/subscribe",
    mountPath: "/api",
    method: "OPTIONS",
    middlewares: [],
    modules: [onRequestOptions14]
  },
  {
    routePath: "/api/subscribe",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost11]
  },
  {
    routePath: "/api/track",
    mountPath: "/api",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet10]
  },
  {
    routePath: "/api/unsubscribe",
    mountPath: "/api",
    method: "GET",
    middlewares: [],
    modules: [onRequestGet11]
  },
  {
    routePath: "/api/unsubscribe",
    mountPath: "/api",
    method: "POST",
    middlewares: [],
    modules: [onRequestPost12]
  }
];

// ../node_modules/path-to-regexp/dist.es2015/index.js
function lexer(str) {
  var tokens = [];
  var i = 0;
  while (i < str.length) {
    var char = str[i];
    if (char === "*" || char === "+" || char === "?") {
      tokens.push({ type: "MODIFIER", index: i, value: str[i++] });
      continue;
    }
    if (char === "\\") {
      tokens.push({ type: "ESCAPED_CHAR", index: i++, value: str[i++] });
      continue;
    }
    if (char === "{") {
      tokens.push({ type: "OPEN", index: i, value: str[i++] });
      continue;
    }
    if (char === "}") {
      tokens.push({ type: "CLOSE", index: i, value: str[i++] });
      continue;
    }
    if (char === ":") {
      var name = "";
      var j = i + 1;
      while (j < str.length) {
        var code = str.charCodeAt(j);
        if (
          // `0-9`
          code >= 48 && code <= 57 || // `A-Z`
          code >= 65 && code <= 90 || // `a-z`
          code >= 97 && code <= 122 || // `_`
          code === 95
        ) {
          name += str[j++];
          continue;
        }
        break;
      }
      if (!name)
        throw new TypeError("Missing parameter name at ".concat(i));
      tokens.push({ type: "NAME", index: i, value: name });
      i = j;
      continue;
    }
    if (char === "(") {
      var count = 1;
      var pattern = "";
      var j = i + 1;
      if (str[j] === "?") {
        throw new TypeError('Pattern cannot start with "?" at '.concat(j));
      }
      while (j < str.length) {
        if (str[j] === "\\") {
          pattern += str[j++] + str[j++];
          continue;
        }
        if (str[j] === ")") {
          count--;
          if (count === 0) {
            j++;
            break;
          }
        } else if (str[j] === "(") {
          count++;
          if (str[j + 1] !== "?") {
            throw new TypeError("Capturing groups are not allowed at ".concat(j));
          }
        }
        pattern += str[j++];
      }
      if (count)
        throw new TypeError("Unbalanced pattern at ".concat(i));
      if (!pattern)
        throw new TypeError("Missing pattern at ".concat(i));
      tokens.push({ type: "PATTERN", index: i, value: pattern });
      i = j;
      continue;
    }
    tokens.push({ type: "CHAR", index: i, value: str[i++] });
  }
  tokens.push({ type: "END", index: i, value: "" });
  return tokens;
}
__name(lexer, "lexer");
function parse(str, options) {
  if (options === void 0) {
    options = {};
  }
  var tokens = lexer(str);
  var _a = options.prefixes, prefixes = _a === void 0 ? "./" : _a, _b = options.delimiter, delimiter = _b === void 0 ? "/#?" : _b;
  var result = [];
  var key = 0;
  var i = 0;
  var path = "";
  var tryConsume = /* @__PURE__ */ __name(function(type) {
    if (i < tokens.length && tokens[i].type === type)
      return tokens[i++].value;
  }, "tryConsume");
  var mustConsume = /* @__PURE__ */ __name(function(type) {
    var value2 = tryConsume(type);
    if (value2 !== void 0)
      return value2;
    var _a2 = tokens[i], nextType = _a2.type, index = _a2.index;
    throw new TypeError("Unexpected ".concat(nextType, " at ").concat(index, ", expected ").concat(type));
  }, "mustConsume");
  var consumeText = /* @__PURE__ */ __name(function() {
    var result2 = "";
    var value2;
    while (value2 = tryConsume("CHAR") || tryConsume("ESCAPED_CHAR")) {
      result2 += value2;
    }
    return result2;
  }, "consumeText");
  var isSafe = /* @__PURE__ */ __name(function(value2) {
    for (var _i = 0, delimiter_1 = delimiter; _i < delimiter_1.length; _i++) {
      var char2 = delimiter_1[_i];
      if (value2.indexOf(char2) > -1)
        return true;
    }
    return false;
  }, "isSafe");
  var safePattern = /* @__PURE__ */ __name(function(prefix2) {
    var prev = result[result.length - 1];
    var prevText = prefix2 || (prev && typeof prev === "string" ? prev : "");
    if (prev && !prevText) {
      throw new TypeError('Must have text between two parameters, missing text after "'.concat(prev.name, '"'));
    }
    if (!prevText || isSafe(prevText))
      return "[^".concat(escapeString(delimiter), "]+?");
    return "(?:(?!".concat(escapeString(prevText), ")[^").concat(escapeString(delimiter), "])+?");
  }, "safePattern");
  while (i < tokens.length) {
    var char = tryConsume("CHAR");
    var name = tryConsume("NAME");
    var pattern = tryConsume("PATTERN");
    if (name || pattern) {
      var prefix = char || "";
      if (prefixes.indexOf(prefix) === -1) {
        path += prefix;
        prefix = "";
      }
      if (path) {
        result.push(path);
        path = "";
      }
      result.push({
        name: name || key++,
        prefix,
        suffix: "",
        pattern: pattern || safePattern(prefix),
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    var value = char || tryConsume("ESCAPED_CHAR");
    if (value) {
      path += value;
      continue;
    }
    if (path) {
      result.push(path);
      path = "";
    }
    var open = tryConsume("OPEN");
    if (open) {
      var prefix = consumeText();
      var name_1 = tryConsume("NAME") || "";
      var pattern_1 = tryConsume("PATTERN") || "";
      var suffix = consumeText();
      mustConsume("CLOSE");
      result.push({
        name: name_1 || (pattern_1 ? key++ : ""),
        pattern: name_1 && !pattern_1 ? safePattern(prefix) : pattern_1,
        prefix,
        suffix,
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    mustConsume("END");
  }
  return result;
}
__name(parse, "parse");
function match(str, options) {
  var keys = [];
  var re = pathToRegexp(str, keys, options);
  return regexpToFunction(re, keys, options);
}
__name(match, "match");
function regexpToFunction(re, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.decode, decode = _a === void 0 ? function(x) {
    return x;
  } : _a;
  return function(pathname) {
    var m = re.exec(pathname);
    if (!m)
      return false;
    var path = m[0], index = m.index;
    var params = /* @__PURE__ */ Object.create(null);
    var _loop_1 = /* @__PURE__ */ __name(function(i2) {
      if (m[i2] === void 0)
        return "continue";
      var key = keys[i2 - 1];
      if (key.modifier === "*" || key.modifier === "+") {
        params[key.name] = m[i2].split(key.prefix + key.suffix).map(function(value) {
          return decode(value, key);
        });
      } else {
        params[key.name] = decode(m[i2], key);
      }
    }, "_loop_1");
    for (var i = 1; i < m.length; i++) {
      _loop_1(i);
    }
    return { path, index, params };
  };
}
__name(regexpToFunction, "regexpToFunction");
function escapeString(str) {
  return str.replace(/([.+*?=^!:${}()[\]|/\\])/g, "\\$1");
}
__name(escapeString, "escapeString");
function flags(options) {
  return options && options.sensitive ? "" : "i";
}
__name(flags, "flags");
function regexpToRegexp(path, keys) {
  if (!keys)
    return path;
  var groupsRegex = /\((?:\?<(.*?)>)?(?!\?)/g;
  var index = 0;
  var execResult = groupsRegex.exec(path.source);
  while (execResult) {
    keys.push({
      // Use parenthesized substring match if available, index otherwise
      name: execResult[1] || index++,
      prefix: "",
      suffix: "",
      modifier: "",
      pattern: ""
    });
    execResult = groupsRegex.exec(path.source);
  }
  return path;
}
__name(regexpToRegexp, "regexpToRegexp");
function arrayToRegexp(paths, keys, options) {
  var parts = paths.map(function(path) {
    return pathToRegexp(path, keys, options).source;
  });
  return new RegExp("(?:".concat(parts.join("|"), ")"), flags(options));
}
__name(arrayToRegexp, "arrayToRegexp");
function stringToRegexp(path, keys, options) {
  return tokensToRegexp(parse(path, options), keys, options);
}
__name(stringToRegexp, "stringToRegexp");
function tokensToRegexp(tokens, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.strict, strict = _a === void 0 ? false : _a, _b = options.start, start = _b === void 0 ? true : _b, _c = options.end, end = _c === void 0 ? true : _c, _d = options.encode, encode = _d === void 0 ? function(x) {
    return x;
  } : _d, _e = options.delimiter, delimiter = _e === void 0 ? "/#?" : _e, _f = options.endsWith, endsWith = _f === void 0 ? "" : _f;
  var endsWithRe = "[".concat(escapeString(endsWith), "]|$");
  var delimiterRe = "[".concat(escapeString(delimiter), "]");
  var route = start ? "^" : "";
  for (var _i = 0, tokens_1 = tokens; _i < tokens_1.length; _i++) {
    var token = tokens_1[_i];
    if (typeof token === "string") {
      route += escapeString(encode(token));
    } else {
      var prefix = escapeString(encode(token.prefix));
      var suffix = escapeString(encode(token.suffix));
      if (token.pattern) {
        if (keys)
          keys.push(token);
        if (prefix || suffix) {
          if (token.modifier === "+" || token.modifier === "*") {
            var mod = token.modifier === "*" ? "?" : "";
            route += "(?:".concat(prefix, "((?:").concat(token.pattern, ")(?:").concat(suffix).concat(prefix, "(?:").concat(token.pattern, "))*)").concat(suffix, ")").concat(mod);
          } else {
            route += "(?:".concat(prefix, "(").concat(token.pattern, ")").concat(suffix, ")").concat(token.modifier);
          }
        } else {
          if (token.modifier === "+" || token.modifier === "*") {
            throw new TypeError('Can not repeat "'.concat(token.name, '" without a prefix and suffix'));
          }
          route += "(".concat(token.pattern, ")").concat(token.modifier);
        }
      } else {
        route += "(?:".concat(prefix).concat(suffix, ")").concat(token.modifier);
      }
    }
  }
  if (end) {
    if (!strict)
      route += "".concat(delimiterRe, "?");
    route += !options.endsWith ? "$" : "(?=".concat(endsWithRe, ")");
  } else {
    var endToken = tokens[tokens.length - 1];
    var isEndDelimited = typeof endToken === "string" ? delimiterRe.indexOf(endToken[endToken.length - 1]) > -1 : endToken === void 0;
    if (!strict) {
      route += "(?:".concat(delimiterRe, "(?=").concat(endsWithRe, "))?");
    }
    if (!isEndDelimited) {
      route += "(?=".concat(delimiterRe, "|").concat(endsWithRe, ")");
    }
  }
  return new RegExp(route, flags(options));
}
__name(tokensToRegexp, "tokensToRegexp");
function pathToRegexp(path, keys, options) {
  if (path instanceof RegExp)
    return regexpToRegexp(path, keys);
  if (Array.isArray(path))
    return arrayToRegexp(path, keys, options);
  return stringToRegexp(path, keys, options);
}
__name(pathToRegexp, "pathToRegexp");

// ../node_modules/wrangler/templates/pages-template-worker.ts
var escapeRegex = /[.+?^${}()|[\]\\]/g;
function* executeRequest(request) {
  const requestPath = new URL(request.url).pathname;
  for (const route of [...routes].reverse()) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath);
    const mountMatchResult = mountMatcher(requestPath);
    if (matchResult && mountMatchResult) {
      for (const handler of route.middlewares.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path: mountMatchResult.path
        };
      }
    }
  }
  for (const route of routes) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: true
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath);
    const mountMatchResult = mountMatcher(requestPath);
    if (matchResult && mountMatchResult && route.modules.length) {
      for (const handler of route.modules.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path: matchResult.path
        };
      }
      break;
    }
  }
}
__name(executeRequest, "executeRequest");
var pages_template_worker_default = {
  async fetch(originalRequest, env, workerContext) {
    let request = originalRequest;
    const handlerIterator = executeRequest(request);
    let data = {};
    let isFailOpen = false;
    const next = /* @__PURE__ */ __name(async (input, init) => {
      if (input !== void 0) {
        let url = input;
        if (typeof input === "string") {
          url = new URL(input, request.url).toString();
        }
        request = new Request(url, init);
      }
      const result = handlerIterator.next();
      if (result.done === false) {
        const { handler, params, path } = result.value;
        const context = {
          request: new Request(request.clone()),
          functionPath: path,
          next,
          params,
          get data() {
            return data;
          },
          set data(value) {
            if (typeof value !== "object" || value === null) {
              throw new Error("context.data must be an object");
            }
            data = value;
          },
          env,
          waitUntil: workerContext.waitUntil.bind(workerContext),
          passThroughOnException: /* @__PURE__ */ __name(() => {
            isFailOpen = true;
          }, "passThroughOnException")
        };
        const response = await handler(context);
        if (!(response instanceof Response)) {
          throw new Error("Your Pages function should return a Response");
        }
        return cloneResponse(response);
      } else if ("ASSETS") {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      } else {
        const response = await fetch(request);
        return cloneResponse(response);
      }
    }, "next");
    try {
      return await next();
    } catch (error) {
      if (isFailOpen) {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      }
      throw error;
    }
  }
};
var cloneResponse = /* @__PURE__ */ __name((response) => (
  // https://fetch.spec.whatwg.org/#null-body-status
  new Response(
    [101, 204, 205, 304].includes(response.status) ? null : response.body,
    response
  )
), "cloneResponse");
export {
  pages_template_worker_default as default
};
