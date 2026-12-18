/**
 * POST /api/upload — raw file body, headers: x-file-name, content-type.
 * Vercel serverless request bodies cap at ~4.5 MB, so uploads are
 * limited to 4 MB here (free Shelby quota is 10 GiB total).
 * Requires x-admin-token when SHELBY_ADMIN_TOKEN is set.
 */
import { shelbyConfig, notConfigured, checkAdmin, s3Request, upstreamError } from "./_s3.js";

export const config = { api: { bodyParser: false } };
const MAX_BYTES = 4 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  if (!shelbyConfig().configured) return notConfigured(res);
  if (!checkAdmin(req, res)) return;

  const fileName = decodeURIComponent(req.headers["x-file-name"] || "file").replace(/[^\w.\- ]/g, "_").slice(0, 180) || "file";
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) return res.status(413).json({ ok: false, error: "File too large. Maximum size is 4 MB." });
    chunks.push(chunk);
  }
  if (!total) return res.status(400).json({ ok: false, error: "Empty file." });

  const key = `${Date.now()}-${fileName}`;
  try {
    const r = await s3Request("PUT", key, { body: Buffer.concat(chunks), contentType: req.headers["content-type"] || "application/octet-stream" });
    if (!r.ok) return res.status(502).json({ ok: false, error: `Shelby storage rejected the upload (HTTP ${r.status}): ${await upstreamError(r)}` });
    return res.status(200).json({ ok: true, key, size: total, fileName });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Could not reach Shelby storage: " + e.message });
  }
}
