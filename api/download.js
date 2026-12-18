/** GET /api/download?key= — stream one object from the Shelby bucket. */
import { shelbyConfig, notConfigured, s3Request, upstreamError } from "./_s3.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "GET only" });
  if (!shelbyConfig().configured) return notConfigured(res);
  const key = req.query?.key || new URL(req.url, "http://x").searchParams.get("key");
  if (!key) return res.status(400).json({ ok: false, error: "Missing key." });
  try {
    const r = await s3Request("GET", key);
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).json({ ok: false, error: `Download failed (HTTP ${r.status}): ${await upstreamError(r)}` });
    const name = key.replace(/^\d+-/, "").replace(/"/g, "");
    res.setHeader("Content-Type", r.headers.get("content-type") || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader("Content-Length", buf.length);
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Could not reach Shelby storage: " + e.message });
  }
}
