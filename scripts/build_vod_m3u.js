"use strict";
const fs = require("fs");
const path = require("path");
const https = require("https");

const WEB_DIR = path.resolve(__dirname, "..");
const VOD_JSON_PATH = path.join(WEB_DIR, "vod_catalog.json");
const VOD_M3U_PATH = path.join(WEB_DIR, "vod.m3u");

const DEFAULT_UA = "Marianflix-VOD/1.0";
const agent = new https.Agent({ keepAlive: true, maxSockets: 32, rejectUnauthorized: false });

const QUERIES = [
  { group: "Películas - Clásicos", kind: "movie", rows: 45, q: "collection:(feature_films) AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Películas - Terror y Sci-Fi", kind: "movie", rows: 35, q: "collection:(feature_films) AND subject:(horror OR \"sci-fi\" OR \"science fiction\") AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Películas - Comedia", kind: "movie", rows: 30, q: "collection:(feature_films) AND subject:(comedy) AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Películas - Cine Noir", kind: "movie", rows: 30, q: "collection:(feature_films) AND subject:(noir OR mystery OR crime) AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Películas - Español", kind: "movie", rows: 25, q: "collection:(feature_films) AND (language:Spanish OR language:spa) AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Series - TV Clásica", kind: "series", rows: 35, q: "collection:(classic_tv) AND mediatype:(movies) AND format:(MPEG4)" },
  { group: "Series - Animación Clásica", kind: "series", rows: 35, q: "collection:(classic_cartoons) AND mediatype:(movies) AND format:(MPEG4)" }
];

const RE_NSFW = /\b(sex|erotic|nudist|porn|xxx|reefer|marihuana|cocaine|nazi|propaganda|seduction|strip|burlesque|fetish|adult)\b/i;

function httpReq(targetUrl, method = "GET", timeoutMs = 10000, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch (e) { return reject(e); }
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method,
        agent,
        headers: { "User-Agent": DEFAULT_UA, Accept: "*/*" }
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          let nextUrl;
          try { nextUrl = new URL(res.headers.location, targetUrl).href; } catch (_) { res.resume(); return reject(new Error("Bad redirect")); }
          res.resume();
          return httpReq(nextUrl, method, timeoutMs, redirectsLeft - 1).then(resolve, reject);
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({
          url: targetUrl,
          status: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks).toString("utf8")
        }));
      }
    );
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error("Timeout")); } catch (_) {} });
    req.on("error", reject);
    req.end();
  });
}

async function runPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, worker));
  return out;
}

function cleanAttr(s) {
  return String(s || "").replace(/["\r\n]/g, " ").trim();
}

function encodeFilePath(name) {
  return String(name || "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function pickBestMp4(files) {
  if (!Array.isArray(files)) return null;
  const mp4s = files.filter((f) => {
    if (!f || !f.name) return false;
    const low = f.name.toLowerCase();
    if (!low.endsWith(".mp4")) return false;
    if (low.includes("_archive.mp4") || low.includes("trailer") || low.includes("sample") || low.includes("preview")) return false;
    const sz = Number(f.size || 0);
    if (sz < 5 * 1024 * 1024 || sz > 1800 * 1024 * 1024) return false;
    return true;
  });
  if (!mp4s.length) return null;
  mp4s.sort((a, b) => {
    const score = (x) => {
      const fmt = String(x.format || "").toLowerCase();
      let s = 0;
      if (fmt.includes("h.264")) s += 100;
      else if (fmt.includes("mpeg4")) s += 50;
      if (/_512kb\.mp4$/i.test(x.name)) s += 20;
      return s;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return Number(b.size || 0) - Number(a.size || 0);
  });
  return mp4s[0];
}

async function main() {
  console.log("[VOD 1/4] Querying Archive.org curated public-domain collections...");
  const seenIds = new Set();
  const candidates = [];

  for (const qObj of QUERIES) {
    const apiUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(qObj.q)}&fl[]=identifier,title,year,downloads&sort[]=downloads+desc&rows=${qObj.rows}&output=json`;
    try {
      const r = await httpReq(apiUrl, "GET", 12000);
      if (r.status !== 200) continue;
      const parsed = JSON.parse(r.body);
      const docs = (parsed && parsed.response && parsed.response.docs) || [];
      let added = 0;
      for (const d of docs) {
        if (!d || !d.identifier || !d.title) continue;
        const id = String(d.identifier).trim();
        const title = String(d.title).trim();
        if (seenIds.has(id) || RE_NSFW.test(title) || RE_NSFW.test(id)) continue;
        seenIds.add(id);
        candidates.push({
          id,
          title,
          year: d.year ? String(d.year).slice(0, 4) : "",
          group: qObj.group,
          kind: qObj.kind
        });
        added++;
      }
      console.log(`  [${qObj.group}] -> ${added} candidates`);
    } catch (e) {
      console.warn(`  [warn] Query failed for ${qObj.group}:`, e.message);
    }
  }

  console.log(`[VOD 2/4] Resolving direct MP4 files for ${candidates.length} candidates...`);
  const resolved = await runPool(candidates, 20, async (cand) => {
    try {
      const mRes = await httpReq(`https://archive.org/metadata/${encodeURIComponent(cand.id)}/files`, "GET", 8000);
      if (mRes.status !== 200) return null;
      const mJson = JSON.parse(mRes.body);
      const mp4 = pickBestMp4(mJson && mJson.result);
      if (!mp4) return null;
      const cleanId = cand.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "item";
      const displayTitle = cand.year && !cand.title.includes(cand.year) ? `${cand.title} (${cand.year})` : cand.title;
      return {
        id: cand.id,
        tvgId: `vod_${cleanId}`,
        title: displayTitle,
        year: cand.year,
        group: cand.group,
        posterUrl: `https://archive.org/services/img/${encodeURIComponent(cand.id)}`,
        streamUrl: `https://archive.org/download/${encodeURIComponent(cand.id)}/${encodeFilePath(mp4.name)}`,
        kind: cand.kind
      };
    } catch (_) {
      return null;
    }
  });

  const validRaw = resolved.filter(Boolean);
  const seenTvg = new Set();
  const catalog = validRaw.map((item) => {
    let tid = item.tvgId;
    let n = 2;
    while (seenTvg.has(tid.toLowerCase())) tid = `${item.tvgId}_${n++}`;
    seenTvg.add(tid.toLowerCase());
    return Object.assign({}, item, { tvgId: tid });
  });

  console.log(`[VOD 3/4] Verifying sample of 5 resolved MP4 streams via HTTP HEAD...`);
  const sampleChecks = await runPool(catalog.slice(0, 5), 5, async (it) => {
    try {
      const h = await httpReq(it.streamUrl, "HEAD", 8000);
      const ct = String(h.headers["content-type"] || "");
      return { title: it.title, status: h.status, ct };
    } catch (e) {
      return { title: it.title, status: 0, ct: e.message };
    }
  });
  sampleChecks.forEach((s) => console.log("  Sample HEAD:", s.title, "->", s.status, s.ct));

  console.log(`[VOD 4/4] Writing vod_catalog.json & vod.m3u (${catalog.length} titles)...`);
  fs.writeFileSync(VOD_JSON_PATH, JSON.stringify(catalog, null, 2), "utf8");

  const lines = ["#EXTM3U"];
  for (const it of catalog) {
    const name = cleanAttr(it.title).replace(/,/g, " ");
    lines.push(`#EXTINF:-1 tvg-id="${cleanAttr(it.tvgId)}" tvg-name="${name}" tvg-logo="${cleanAttr(it.posterUrl)}" group-title="${cleanAttr(it.group)}",${name}`);
    lines.push(it.streamUrl);
  }
  fs.writeFileSync(VOD_M3U_PATH, lines.join("\n") + "\n", "utf8");
  console.log("[VOD DONE] Total VOD items:", catalog.length);
}

main().catch((e) => {
  console.error("VOD FATAL:", e);
  process.exit(1);
});
