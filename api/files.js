/**
 * GET /api/files — list objects in the Shelby bucket.
 * DELETE /api/files?key= — delete one object (admin token if set).
 */
import { shelbyConfig, notConfigured, checkAdmin, s3Request, parseListXml, upstreamError } from "./_s3.js";

export default async function handler(req, res) {
  if (!shelbyConfig().configured) return notConfigured(res);
  try {
    if (req.method === "GET") {
      const r = await s3Request("GET", "", { query: "list-type=2" });
      if (!r.ok) return res.status(502).json({ ok: false, error: `Shelby storage list failed (HTTP ${r.status}): ${await upstreamError(r)}` });
      const files = parseListXml(await r.text()).sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified)));
      const totalBytes = files.reduce((s, f) => s + f.size, 0);
      return res.status(200).json({ ok: true, files, totalBytes, quotaBytes: 10 * 1024 * 1024 * 1024 });
    }
    if (req.method === "DELETE") {
      if (!checkAdmin(req, res)) return;
      const key = req.query?.key || new URL(req.url, "http://x").searchParams.get("key");
      if (!key) return res.status(400).json({ ok: false, error: "Missing key." });
      const r = await s3Request("DELETE", key);
      if (!r.ok && r.status !== 204) return res.status(502).json({ ok: false, error: `Delete failed (HTTP ${r.status}): ${await upstreamError(r)}` });
      return res.status(200).json({ ok: true, key });
    }
    return res.status(405).json({ ok: false, error: "GET or DELETE only" });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Could not reach Shelby storage: " + e.message });
  }
}
