/**
 * Shelby S3-compatible storage — no-dependency SigV4 client.
 * Endpoint: https://s3.beta.shelby.xyz, region "default", path-style.
 * Credentials ONLY from Vercel env vars, never hardcoded:
 *   SHELBY_ACCESS_KEY_ID, SHELBY_SECRET_ACCESS_KEY, SHELBY_BUCKET
 * Optional SHELBY_ADMIN_TOKEN: when set, upload/delete require it
 * via the x-admin-token header.
 */
import crypto from "node:crypto";

const ENDPOINT = "https://s3.beta.shelby.xyz";
const REGION = "default";
const SERVICE = "s3";

export function shelbyConfig() {
  const accessKeyId = process.env.SHELBY_ACCESS_KEY_ID || "";
  const secretAccessKey = process.env.SHELBY_SECRET_ACCESS_KEY || "";
  const bucket = process.env.SHELBY_BUCKET || "";
  return { accessKeyId, secretAccessKey, bucket, configured: !!(accessKeyId && secretAccessKey && bucket) };
}

export function notConfigured(res) {
  return res.status(503).json({
    ok: false,
    error: "Shelby storage not configured yet — add SHELBY_ACCESS_KEY_ID, SHELBY_SECRET_ACCESS_KEY and SHELBY_BUCKET in Vercel Environment Variables, then redeploy.",
  });
}

/** Returns true if request may write (upload/delete). */
export function checkAdmin(req, res) {
  const token = process.env.SHELBY_ADMIN_TOKEN || "";
  if (!token) return true; // open mode; README warns to set a token
  if ((req.headers["x-admin-token"] || "") === token) return true;
  res.status(401).json({ ok: false, error: "Admin token required for this action." });
  return false;
}

const sha256hex = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

export function signRequest({ method, path, query = "", headers = {}, body = Buffer.alloc(0), accessKeyId, secretAccessKey, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const host = new URL(ENDPOINT).host;
  const payloadHash = sha256hex(body);
  const allHeaders = { ...headers, host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const signedHeaderNames = Object.keys(allHeaders).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = signedHeaderNames.map((h) => `${h}:${String(allHeaders[h]).trim()}\n`).join("");
  const canonicalRequest = [method, path, query, canonicalHeaders, signedHeaderNames.join(";"), payloadHash].join("\n");
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  let key = hmac("AWS4" + secretAccessKey, dateStamp);
  key = hmac(key, REGION); key = hmac(key, SERVICE); key = hmac(key, "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(stringToSign).digest("hex");
  return {
    url: `${ENDPOINT}${path}${query ? "?" + query : ""}`,
    headers: {
      ...headers,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaderNames.join(";")}, Signature=${signature}`,
    },
  };
}

const encKey = (key) => key.split("/").map(encodeURIComponent).join("/");

export async function s3Request(method, key, { body = Buffer.alloc(0), contentType, query = "" } = {}) {
  const cfg = shelbyConfig();
  const path = `/${encodeURIComponent(cfg.bucket)}${key ? "/" + encKey(key) : ""}`;
  const headers = contentType ? { "content-type": contentType } : {};
  const signed = signRequest({ method, path, query, headers, body, ...cfg });
  return fetch(signed.url, { method, headers: signed.headers, body: method === "GET" || method === "DELETE" ? undefined : body });
}

export function parseListXml(xml) {
  const files = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = m[1];
    const get = (tag) => (block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)) || [])[1] || "";
    files.push({
      key: get("Key").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'),
      size: Number(get("Size")) || 0,
      lastModified: get("LastModified") || null,
    });
  }
  return files;
}

export async function upstreamError(r) {
  try { const t = await r.text(); const code = (t.match(/<Code>([^<]+)<\/Code>/)||[])[1]; const msg = (t.match(/<Message>([^<]+)<\/Message>/)||[])[1]; return [code,msg].filter(Boolean).join(": ") || t.slice(0,200); } catch(_) { return ""; }
}
