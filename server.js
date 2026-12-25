"use strict";
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const url = require("url");
const crypto = require("crypto");
const magis = require("./magis.js");
const dnsx = require("./dnsx.js");

const PORT = process.env.PORT || 3080;

const DEFAULT_LIVE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const httpKeepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 128, keepAliveMsecs: 15000 });
const httpsKeepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 128, keepAliveMsecs: 15000, rejectUnauthorized: false });

const streamTokens = new Map();

function registerStream(targetUrl, headers, isLive, extra) {
  const token = crypto.randomBytes(10).toString("hex");
  streamTokens.set(token, Object.assign({
    url: targetUrl,
    headers: headers || {},
    isLive: !!isLive,
    at: Date.now()
  }, extra || {}));
  if (streamTokens.size > 500) {
    const oldest = streamTokens.keys().next().value;
    streamTokens.delete(oldest);
  }
  return token;
}

function b64uEncode(str) {
  return Buffer.from(String(str || ""), "utf8").toString("base64url");
}

function b64uDecode(str) {
  try {
    return Buffer.from(String(str || ""), "base64url").toString("utf8");
  } catch (_) {
    return "";
  }
}

function isPublicIpv4(ip) {
  const s = String(ip || "").trim();
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false;
  const a = parseInt(m[1], 10);
  const b = parseInt(m[2], 10);
  const c = parseInt(m[3], 10);
  const d = parseInt(m[4], 10);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 192 && b === 168) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a >= 224) return false;
  return true;
}

function isDnsError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NODATA") return true;
  return /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(String(err.message || ""));
}

const DOH_RESCUE_TTL_MS = 10 * 60 * 1000;
const dohRescuedHosts = new Map();
const proxyStats = {
  startedAt: Date.now(),
  manifestsServed: 0,
  segmentsServed: 0,
  mirrorRequests: 0,
  mirrorFailovers: 0,
  dnsFallbackHits: 0,
  upstreamErrors: 0
};

function getCachedDohIp(host) {
  const key = String(host || "").toLowerCase();
  if (!key) return "";
  const entry = dohRescuedHosts.get(key);
  if (!entry) return "";
  if (Date.now() - entry.at > DOH_RESCUE_TTL_MS || !isPublicIpv4(entry.ip)) {
    dohRescuedHosts.delete(key);
    return "";
  }
  return entry.ip;
}

function resolvePublicViaDoh(host, cb) {
  const key = String(host || "").toLowerCase();
  if (!key) return cb(new Error("Empty host"));
  dnsx.resolve(
    key,
    (dErr, dRes) => {
      if (dErr || !dRes || !Array.isArray(dRes.ips)) {
        return cb(dErr || new Error("DoH resolve failed"));
      }
      const validIps = dRes.ips.filter(isPublicIpv4);
      if (!validIps.length) return cb(new Error("No public IPv4 from DoH"));
      const ip = dnsx.dial(key, validIps);
      if (!isPublicIpv4(ip)) return cb(new Error("Disallowed DoH IP"));
      if (dohRescuedHosts.size >= 200) {
        const oldest = dohRescuedHosts.keys().next().value;
        dohRescuedHosts.delete(oldest);
      }
      dohRescuedHosts.set(key, { ip, at: Date.now() });
      cb(null, ip);
    },
    { dohOnly: true, preferDoh: true }
  );
}

function isAllowedUpstreamUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  if (!/^https?:\/\//i.test(rawUrl.trim())) return false;
  try {
    const p = new URL(rawUrl.trim());
    const h = (p.hostname || "").toLowerCase();
    if (!h) return false;
    if (h === "localhost" || h === "::1" || h === "0.0.0.0") return false;
    if (/^(127\.|10\.|169\.254\.|192\.168\.)/.test(h)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
    return true;
  } catch (_) {
    return false;
  }
}

function rewriteHlsManifest(rawManifest, targetUrl, makeManifestUrl, makeAssetUrl) {
  const lines = String(rawManifest || "").split(/\r?\n/);
  let prevWasStreamInf = false;
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        prevWasStreamInf = trimmed.startsWith("#EXT-X-STREAM-INF");
        const isManifestAttrTag =
          trimmed.startsWith("#EXT-X-MEDIA") ||
          trimmed.startsWith("#EXT-X-I-FRAME-STREAM-INF");
        const isAssetAttrTag =
          trimmed.startsWith("#EXT-X-KEY") ||
          trimmed.startsWith("#EXT-X-MAP");
        if (isManifestAttrTag || isAssetAttrTag) {
          return line.replace(/URI="([^"]+)"/gi, (_, rawUri) => {
            try {
              const abs = new URL(rawUri, targetUrl).href;
              const nextUri = isManifestAttrTag ? makeManifestUrl(abs) : makeAssetUrl(abs);
              return `URI="${nextUri}"`;
            } catch (_) {
              return `URI="${rawUri}"`;
            }
          });
        }
        return line;
      }
      const wasStreamInf = prevWasStreamInf;
      prevWasStreamInf = false;
      try {
        const abs = new URL(trimmed, targetUrl).href;
        const looksAsset = /\.(ts|m4s|mp4|aac|mp3|vtt|webvtt|key)(\?|$)/i.test(abs);
        const looksManifest = wasStreamInf || (!looksAsset && (/\.m3u8(\?|$)/i.test(abs) || /chunklist|playlist|manifest/i.test(abs)));
        return looksManifest ? makeManifestUrl(abs) : makeAssetUrl(abs);
      } catch (_) {
        return line;
      }
    })
    .join("\n");
}

function swapTsPids(buf, pidA, pidB) {
  if (!pidA || !pidB || pidA === pidB) return buf;
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    if (buf[off] !== 0x47) continue;
    const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
    let nextPid = -1;
    if (pid === pidA) nextPid = pidB;
    else if (pid === pidB) nextPid = pidA;
    if (nextPid >= 0) {
      buf[off + 1] = (buf[off + 1] & 0xe0) | ((nextPid >> 8) & 0x1f);
      buf[off + 2] = nextPid & 0xff;
    }
  }
  return buf;
}

function fetchRangeBuffer(targetUrl, customHeaders, startByte, endByte) {
  return new Promise((resolve, reject) => {
    const parsed = url.parse(targetUrl);
    const isHttps = parsed.protocol === "https:";
    const host = parsed.hostname;
    dnsx.resolve(host, (dErr, dRes) => {
      const ip = (!dErr && dRes && dRes.ips && dRes.ips[0]) || host;
      const reqHeaders = Object.assign({}, customHeaders || {}, {
        Host: parsed.host,
        Range: `bytes=${startByte}-${endByte}`
      });
      const req = (isHttps ? https : http).request({
        hostname: ip,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.path,
        method: "GET",
        servername: host,
        rejectUnauthorized: false,
        headers: reqHeaders,
        timeout: 15000
      }, (resp) => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
          resp.resume();
          return fetchRangeBuffer(url.resolve(targetUrl, resp.headers.location), customHeaders, startByte, endByte).then(resolve, reject);
        }
        const chunks = [];
        resp.on("data", c => chunks.push(c));
        resp.on("end", () => {
          const cr = String(resp.headers["content-range"] || "");
          const m = /\/(\d+)$/.exec(cr);
          const totalLen = m ? parseInt(m[1], 10) : parseInt(resp.headers["content-length"] || "0", 10);
          resolve({ status: resp.statusCode, totalLen, buf: Buffer.concat(chunks) });
        });
      });
      req.on("error", reject);
      req.end();
    });
  });
}

async function probeTsInfo(targetUrl, headers) {
  try {
    const { totalLen, buf } = await fetchRangeBuffer(targetUrl, headers, 0, 18799);
    let pmtPid = -1;
    let patPacket = null;
    let pmtPacket = null;
    const audioPids = [];
    const AUDIO_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x82, 0x86, 0x87]);
    for (let off = 0; off + 188 <= buf.length; off += 188) {
      if (buf[off] !== 0x47) continue;
      const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
      const pusi = (buf[off + 1] & 0x40) !== 0;
      const afc = (buf[off + 3] >> 4) & 0x3;
      let pos = off + 4;
      if (afc === 2) continue;
      if (afc === 3) pos += 1 + buf[pos];
      if (pusi) pos += 1 + buf[pos];
      if (pid === 0 && pmtPid < 0) {
        patPacket = Buffer.from(buf.subarray(off, off + 188));
        const secLen = ((buf[pos + 1] & 0x0f) << 8) | buf[pos + 2];
        const end = Math.min(off + 188, pos + 3 + secLen - 4);
        for (let p = pos + 8; p + 4 <= end; p += 4) {
          const progNum = (buf[p] << 8) | buf[p + 1];
          if (progNum !== 0) {
            pmtPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
            break;
          }
        }
      } else if (pid === pmtPid && !pmtPacket) {
        pmtPacket = Buffer.from(buf.subarray(off, off + 188));
        const secLen = ((buf[pos + 1] & 0x0f) << 8) | buf[pos + 2];
        const progInfoLen = ((buf[pos + 10] & 0x0f) << 8) | buf[pos + 11];
        const end = Math.min(off + 188, pos + 3 + secLen - 4);
        let p = pos + 12 + progInfoLen;
        while (p + 5 <= end) {
          const stType = buf[p];
          const esPid = ((buf[p + 1] & 0x1f) << 8) | buf[p + 2];
          const esInfoLen = ((buf[p + 3] & 0x0f) << 8) | buf[p + 4];
          if (AUDIO_TYPES.has(stType) && !audioPids.includes(esPid)) audioPids.push(esPid);
          p += 5 + esInfoLen;
        }
        break;
      }
    }
    return { totalLen: totalLen || 0, audioPids, patPacket, pmtPacket };
  } catch (_) {
    return { totalLen: 0, audioPids: [], patPacket: null, pmtPacket: null };
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Private-Network": "true",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function getRequestOrigin(req) {
  const proto = (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
  const reqHost = req.headers.host || ("localhost:" + PORT);
  return `${proto}://${reqHost}`;
}

function proxyRequest(targetUrl, customHeaders, clientReq, clientRes, onBodyTransform, opts) {
  const cfg = opts || {};
  const redirectDepth = cfg.redirectDepth || 0;
  const useDnsx = cfg.useDnsx !== undefined ? !!cfg.useDnsx : true;
  const retriesLeft = cfg.retriesLeft !== undefined ? cfg.retriesLeft : 1;
  let dnsSource = (cfg.forceDoh || cfg.resolvedDohIp) ? "doh" : (useDnsx ? "dnsx" : "system");
  if (redirectDepth > 6) {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      clientRes.end("Too many redirects");
    }
    return;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    if (!clientRes.headersSent) {
      clientRes.writeHead(400, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      clientRes.end("Invalid upstream URL");
    }
    return;
  }
  const isHttps = parsed.protocol === "https:";
  const host = parsed.hostname;
  if (!host) {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      clientRes.end("Invalid upstream host");
    }
    return;
  }

  const doRequest = (resolvedIp) => {
    let clientAborted = false;
    if (clientReq && clientReq.destroyed) return;
    const reqHeaders = Object.assign(
      {
        "User-Agent": DEFAULT_LIVE_UA,
        Accept: "*/*"
      },
      customHeaders || {},
      { Host: parsed.host }
    );
    if (onBodyTransform) {
      reqHeaders["Accept-Encoding"] = "identity";
    } else if (clientReq && clientReq.headers && clientReq.headers.range) {
      reqHeaders.Range = clientReq.headers.range;
    }

    const options = {
      hostname: resolvedIp || host,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: "GET",
      agent: isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent,
      servername: host,
      rejectUnauthorized: false,
      headers: reqHeaders
    };

    let retried = false;
    const scheduleTransientRetry = (errMsg) => {
      if (retried || clientAborted || clientRes.headersSent || retriesLeft <= 0) return false;
      retried = true;
      setTimeout(() => {
        if (!clientAborted && !clientRes.headersSent) {
          proxyRequest(targetUrl, customHeaders, clientReq, clientRes, onBodyTransform, {
            redirectDepth,
            useDnsx,
            retriesLeft: retriesLeft - 1,
            forceDoh: cfg.forceDoh,
            resolvedDohIp: cfg.resolvedDohIp
          });
        }
      }, 250);
      return true;
    };

    const upReq = (isHttps ? https : http).request(options, (upRes) => {
      if (
        upRes.statusCode >= 300 &&
        upRes.statusCode < 400 &&
        upRes.headers.location
      ) {
        let nextUrl;
        try {
          nextUrl = new URL(upRes.headers.location, targetUrl).href;
        } catch (_) {
          upRes.resume();
          if (!clientRes.headersSent) {
            clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
            clientRes.end("Invalid redirect URL");
          }
          return;
        }
        upRes.resume();
        return proxyRequest(nextUrl, customHeaders, clientReq, clientRes, onBodyTransform, {
          redirectDepth: redirectDepth + 1,
          useDnsx,
          retriesLeft
        });
      }

      if ((upRes.statusCode === 502 || upRes.statusCode === 503 || upRes.statusCode === 504) && retriesLeft > 0 && !clientRes.headersSent) {
        upRes.resume();
        if (scheduleTransientRetry("HTTP " + upRes.statusCode)) return;
      }

      if (onBodyTransform) {
        const chunks = [];
        upRes.on("data", (c) => chunks.push(c));
        upRes.on("error", (err) => {
          if (scheduleTransientRetry(err.message)) return;
          if (!clientRes.headersSent) {
            proxyStats.upstreamErrors += 1;
            clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
            clientRes.end("Upstream read error: " + err.message);
          }
        });
        upRes.on("end", () => {
          if (retried) return;
          const rawBuf = Buffer.concat(chunks);
          onBodyTransform(upRes.statusCode || 200, upRes.headers, rawBuf.toString("utf8"), targetUrl, rawBuf, dnsSource);
        });
        return;
      }

      const outHeaders = {
        "Content-Type": upRes.headers["content-type"] || "video/mp2t",
        "Accept-Ranges": upRes.headers["accept-ranges"] || "bytes",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "X-Marianflix-DNS": dnsSource
      };
      if (upRes.headers["content-length"]) outHeaders["Content-Length"] = upRes.headers["content-length"];
      if (upRes.headers["content-range"]) outHeaders["Content-Range"] = upRes.headers["content-range"];

      clientRes.writeHead(upRes.statusCode || 200, outHeaders);
      upRes.pipe(clientRes);
      upRes.on("error", () => {
        try { clientRes.end(); } catch (_) {}
      });
      if (clientReq) {
        clientReq.on("close", () => {
          clientAborted = true;
          try { upRes.destroy(); } catch (_) {}
          try { upReq.destroy(); } catch (_) {}
        });
      }
    });

    upReq.setTimeout(15000, () => {
      try { upReq.destroy(new Error("Upstream timeout")); } catch (_) {}
    });
    upReq.on("error", (err) => {
      if (!useDnsx && !cfg.forceDoh && isDnsError(err) && !clientAborted && !clientRes.headersSent && !retried) {
        retried = true;
        resolvePublicViaDoh(host, (dErr, ip) => {
          if (clientAborted || clientRes.headersSent) return;
          if (!dErr && ip) {
            proxyStats.dnsFallbackHits += 1;
            return proxyRequest(targetUrl, customHeaders, clientReq, clientRes, onBodyTransform, {
              redirectDepth,
              useDnsx: false,
              retriesLeft,
              forceDoh: true,
              resolvedDohIp: ip
            });
          }
          proxyStats.upstreamErrors += 1;
          clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
          clientRes.end("Upstream DNS error: " + err.message);
        });
        return;
      }
      if (scheduleTransientRetry(err.message)) return;
      if (!clientRes.headersSent) {
        proxyStats.upstreamErrors += 1;
        clientRes.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
        clientRes.end("Upstream error: " + err.message);
      }
    });
    upReq.end();
  };

  if (useDnsx) {
    dnsx.resolve(host, (dErr, dRes) => {
      const ip = (!dErr && dRes && dRes.ips && dRes.ips[0]) || host;
      if (dErr === null && dRes && dRes.source) dnsSource = dRes.source;
      doRequest(ip);
    });
  } else if (cfg.resolvedDohIp && isPublicIpv4(cfg.resolvedDohIp)) {
    dnsSource = "doh";
    doRequest(cfg.resolvedDohIp);
  } else {
    const cachedDoh = getCachedDohIp(host);
    if (cachedDoh) {
      dnsSource = "doh";
      doRequest(cachedDoh);
    } else {
      doRequest(host);
    }
  }
}

const SHELF_IDS = {
  movies: {
    "2026": 76264,
    "2026_teatrales": 79105,
    "all": 76263,
    "acción": 76275,
    "comedia": 76274,
    "crimen": 76272,
    "terror": 76273,
    "horror": 76273,
    "familia": 76277,
    "fantasía": 76278,
    "historia": 76279,
    "misterio": 76281,
    "romance": 76282,
    "suspenso": 76283,
    "ciencia ficción": 76286,
    "biografía": 76287,
    "documental": 88832,
    "aventura": 76288,
    "hbo": 76266,
    "prime video": 76267,
    "apple tv+": 76268
  },
  series: {
    "2026": 76237,
    "all": 76235,
    "drama": 76245,
    "familia": 76254,
    "fantasía": 76249,
    "historia": 76250,
    "misterio": 76248,
    "romance": 76251,
    "suspenso": 76252,
    "guerra": 76256,
    "ciencia ficción": 76258,
    "biografía": 76255,
    "documental": 88831,
    "crimen": 76259,
    "terror": 76260,
    "horror": 76260,
    "comedia": 76262,
    "telenovelas": 76236,
    "serie turquía": 84219,
    "drama coreano": 79106,
    "hbo": 76243,
    "prime video": 76238
  }
};

function mapShelveAsset(a, defaultKind, rowLabel) {
  if (!a || !a.contentId) return null;
  const posterList = Array.isArray(a.posterList) ? a.posterList : [];
  const pickImg = (t) => {
    const f = posterList.find(p => p && p.fileType === t && p.fileUrl);
    return f ? String(f.fileUrl).trim() : "";
  };
  const poster = pickImg("icon") || pickImg("poster") || a.posterUrl || "";
  const backdrop = pickImg("stage") || pickImg("poster") || poster;
  const rel = String(a.releaseTime || a.releaseDate || "").trim();
  const yr = /^\d{4}/.test(rel) ? rel.slice(0, 4) : "";
  const isSer = a.programType === "teleplay" || a.programType === "series" || defaultKind === "series";
  const genres = String(a.tags || "").split(",").map(s => s.trim()).filter(Boolean);
  return {
    id: String(a.contentId),
    title: String(a.name || a.title || ""),
    kind: isSer ? "series" : "movie",
    year: yr,
    releaseDate: rel,
    score: a.score != null ? String(a.score) : "",
    duration: String(a.duration || ""),
    genres,
    synopsis: String(a.description || a.synopsis || ""),
    poster,
    backdrop,
    row: rowLabel || ""
  };
}

const SHELVE_CACHE_TTL_MS = 10 * 60 * 1000;
const shelveCache = new Map();
const shelveInflight = new Map();
const homeMergedCache = new Map();

function fetchShelve(columnId, pageNum, pageSize, defaultKind, rowLabel) {
  const col = Number(columnId);
  const pg = pageNum || 1;
  const ps = pageSize || 100;
  const key = `${col}:${pg}:${ps}`;
  const cached = shelveCache.get(key);
  if (cached && cached.items.length > 0 && (Date.now() - cached.at) < SHELVE_CACHE_TTL_MS) {
    return Promise.resolve({ items: cached.items, total: cached.total, cached: true });
  }
  const inflight = shelveInflight.get(key);
  if (inflight) return inflight;

  const p = new Promise((resolve) => {
    magis.call(
      "v3/getShelveData",
      {
        columnId: col,
        columnType: "2",
        pageSize: ps,
        pageNum: pg,
        numDisplay: null,
        encryptVersion: 0
      },
      (err, data) => {
        shelveInflight.delete(key);
        if (err || !data || !Array.isArray(data.assetList)) {
          return resolve({ items: [], total: 0 });
        }
        const items = data.assetList.map(a => mapShelveAsset(a, defaultKind, rowLabel)).filter(Boolean);
        const result = { items, total: data.assetListTotalSize || items.length };
        if (items.length > 0) {
          shelveCache.set(key, { at: Date.now(), items, total: result.total });
        }
        resolve(result);
      }
    );
  });
  shelveInflight.set(key, p);
  return p;
}

// Load Custom VOD M3U backup list (shared across Web & Roku when portal VOD is paused)
const CUSTOM_VOD_FILE = path.join(__dirname, "custom_vod.json");
const PROXY_CONFIG_FILE = path.join(__dirname, "proxy_config.json");
let customVodState = { m3uUrl: "", items: [] };
try {
  const saved = JSON.parse(fs.readFileSync(CUSTOM_VOD_FILE, "utf8"));
  if (saved && Array.isArray(saved.items)) customVodState = saved;
} catch (_) {}
if (process.env.MANUAL_PROXY_URL || process.env.PROXY_URL) {
  magis.setManualProxy(String(process.env.MANUAL_PROXY_URL || process.env.PROXY_URL).trim());
}
try {
  const savedProxy = JSON.parse(fs.readFileSync(PROXY_CONFIG_FILE, "utf8"));
  if (savedProxy && savedProxy.proxyUrl) magis.setManualProxy(savedProxy.proxyUrl);
} catch (_) {}

function saveProxyConfig(proxyUrl) {
  try { fs.writeFileSync(PROXY_CONFIG_FILE, JSON.stringify({ proxyUrl: String(proxyUrl || "") }, null, 2)); } catch (_) {}
}

function saveCustomVod() {
  try { fs.writeFileSync(CUSTOM_VOD_FILE, JSON.stringify(customVodState, null, 2)); } catch (_) {}
}

function readJsonBody(req, cb) {
  let body = "";
  req.on("data", chunk => { body += chunk; if (body.length > 512000) req.destroy(); });
  req.on("end", () => {
    try { cb(null, JSON.parse(body || "{}")); } catch (e) { cb(e); }
  });
}

// Auto-refresh seeds in background every 15 min if portal session is not active
setInterval(() => {
  if (!magis.session || !magis.session.ready) {
    try { magis.forceRefreshSeeds(() => {}); } catch (_) {}
  }
}, 15 * 60 * 1000);

// Load Mariantv_plus direct channels once at startup & refresh only if file mtime changes (max once per 30s)
const LIVE_CHANNELS_FILE = path.join(__dirname, "live_channels.json");
let localTvPlusChannels = [];
let localTvPlusMtimeMs = 0;
let localTvPlusLastCheck = 0;

function getLocalTvPlusChannels() {
  const now = Date.now();
  if (localTvPlusChannels.length && (now - localTvPlusLastCheck) < 30000) {
    return localTvPlusChannels;
  }
  localTvPlusLastCheck = now;
  try {
    const st = fs.statSync(LIVE_CHANNELS_FILE);
    if (localTvPlusChannels.length && st.mtimeMs === localTvPlusMtimeMs) {
      return localTvPlusChannels;
    }
    const rawTv = JSON.parse(fs.readFileSync(LIVE_CHANNELS_FILE, "utf8"));
    if (Array.isArray(rawTv)) {
      localTvPlusChannels = rawTv.filter(c => c && c.id && c.streamUrl).map((c, idx) => {
        const ch = {
          channelCode: String(c.id),
          id: String(c.id),
          index: c.channelNumber || (101 + idx),
          number: c.channelNumber || (101 + idx),
          name: String(c.title || ("Canal " + (101 + idx))),
          title: String(c.title || ("Canal " + (101 + idx))),
          category: String(c.category || "Argentina"),
          logo: String(c.posterUrl || ""),
          poster: String(c.posterUrl || ""),
          streamUrl: String(c.streamUrl || "")
        };
        if (c.userAgent) ch.userAgent = String(c.userAgent);
        if (c.referrer) ch.referrer = String(c.referrer);
        if (c.needsProxy) ch.needsProxy = true;
        return ch;
      });
      localTvPlusMtimeMs = st.mtimeMs;
    }
  } catch (_) {}
  return localTvPlusChannels;
}
getLocalTvPlusChannels();

const CHANNEL_MIRRORS_FILE = path.join(__dirname, "channel_mirrors.json");
const MIRROR_STICKY_MS = 5 * 60 * 1000;
const MIRROR_QUARANTINE_MS = 3 * 60 * 1000;
let cachedChannelMirrors = {};
let channelMirrorsMtimeMs = 0;
let channelMirrorsLastCheck = 0;
const mirrorHealth = new Map();

function getChannelMirrors() {
  const now = Date.now();
  if (channelMirrorsLastCheck && (now - channelMirrorsLastCheck) < 30000) {
    return cachedChannelMirrors;
  }
  channelMirrorsLastCheck = now;
  try {
    const st = fs.statSync(CHANNEL_MIRRORS_FILE);
    if (st.mtimeMs === channelMirrorsMtimeMs) return cachedChannelMirrors;
    const raw = JSON.parse(fs.readFileSync(CHANNEL_MIRRORS_FILE, "utf8"));
    if (raw && typeof raw === "object") {
      cachedChannelMirrors = raw;
      channelMirrorsMtimeMs = st.mtimeMs;
    }
  } catch (_) {}
  return cachedChannelMirrors;
}
getChannelMirrors();

function fetchManifestOnce(targetUrl, customHeaders, timeoutMs = 7000, redirectsLeft = 5, opts = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch (e) { return reject(e); }
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const t0 = opts.startedAt || Date.now();
    const cachedIp = (!opts.resolvedDohIp && !opts.forceDoh) ? getCachedDohIp(parsed.hostname) : "";
    const connectHost = (opts.resolvedDohIp && isPublicIpv4(opts.resolvedDohIp))
      ? opts.resolvedDohIp
      : (cachedIp || parsed.hostname);
    const dnsSource = (connectHost !== parsed.hostname) ? "doh" : "system";
    const reqHeaders = Object.assign(
      { "User-Agent": DEFAULT_LIVE_UA, Accept: "*/*", "Accept-Encoding": "identity" },
      customHeaders || {},
      { Host: parsed.host }
    );
    let settled = false;
    const finishResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const finishReject = (err) => { if (!settled) { settled = true; reject(err); } };
    const req = mod.request(
      {
        hostname: connectHost,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: "GET",
        agent: isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent,
        servername: parsed.hostname,
        rejectUnauthorized: false,
        headers: reqHeaders
      },
      (upRes) => {
        if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location && redirectsLeft > 0) {
          let nextUrl;
          try { nextUrl = new URL(upRes.headers.location, targetUrl).href; } catch (_) { upRes.resume(); return finishReject(new Error("Bad redirect")); }
          upRes.resume();
          return fetchManifestOnce(nextUrl, customHeaders, timeoutMs, redirectsLeft - 1, { startedAt: t0 }).then(finishResolve, finishReject);
        }
        const chunks = [];
        let total = 0;
        upRes.on("data", (c) => {
          chunks.push(c);
          total += c.length;
          if (total > 2 * 1024 * 1024) { try { req.destroy(); } catch (_) {} }
        });
        upRes.on("error", finishReject);
        upRes.on("end", () => {
          finishResolve({
            status: upRes.statusCode || 0,
            headers: upRes.headers || {},
            finalUrl: targetUrl,
            body: Buffer.concat(chunks).toString("utf8"),
            ms: Date.now() - t0,
            dnsSource
          });
        });
      }
    );
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error("Mirror timeout")); } catch (_) {} });
    req.on("error", (err) => {
      if (!opts.forceDoh && isDnsError(err) && !settled) {
        settled = true;
        return resolvePublicViaDoh(parsed.hostname, (dErr, ip) => {
          if (!dErr && ip) {
            proxyStats.dnsFallbackHits += 1;
            return fetchManifestOnce(targetUrl, customHeaders, timeoutMs, redirectsLeft, {
              forceDoh: true,
              resolvedDohIp: ip,
              startedAt: t0
            }).then(resolve, reject);
          }
          reject(err);
        });
      }
      finishReject(err);
    });
    req.end();
  });
}

const UPCOMING_CACHE_TTL_MS = 30 * 60 * 1000;
let upcomingCache = { at: 0, payload: null };

function fetchExternalJson(targetUrl, timeoutMs = 8000, depth = 0) {
  return new Promise((resolve) => {
    if (depth > 3) return resolve(null);
    let p;
    try { p = new URL(targetUrl); } catch (_) { return resolve(null); }
    const mod = p.protocol === "https:" ? https : http;
    const req = mod.request({
      hostname: p.hostname,
      port: p.port || (p.protocol === "https:" ? 443 : 80),
      path: p.pathname + p.search,
      method: "GET",
      agent: p.protocol === "https:" ? httpsKeepAliveAgent : httpKeepAliveAgent,
      headers: { "User-Agent": "Marianflix/2.0", "Accept": "application/json" }
    }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        let nextUrl = "";
        try { nextUrl = new URL(r.headers.location, targetUrl).href; } catch (_) { return resolve(null); }
        return fetchExternalJson(nextUrl, timeoutMs, depth + 1).then(resolve);
      }
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        if (r.statusCode < 200 || r.statusCode >= 300) return resolve(null);
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (_) { resolve(null); }
      });
    });
    req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch (_) {} resolve(null); });
    req.on("error", () => resolve(null));
    req.end();
  });
}

function formatEsDateLabel(isoDate, todayStr) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return "Próximamente";
  const clean = isoDate.slice(0, 10);
  const months = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
  const parts = clean.split("-");
  const yr = parts[0];
  const mo = months[(parseInt(parts[1], 10) || 1) - 1] || parts[1];
  const day = parseInt(parts[2], 10) || 1;
  const dTarget = Date.parse(clean + "T00:00:00Z");
  const dToday = Date.parse(todayStr + "T00:00:00Z");
  const diffDays = Math.round((dTarget - dToday) / 86400000);
  if (diffDays === 0) return `Hoy • ${day} ${mo}`;
  if (diffDays === 1) return `Mañana • ${day} ${mo}`;
  if (diffDays > 1 && diffDays <= 30) return `En ${diffDays} días • ${day} ${mo}`;
  if (diffDays < 0 && diffDays >= -30) return `Recién llegado • ${day} ${mo}`;
  return `${day} ${mo} ${yr}`;
}

function normUpcomingTitle(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

async function buildUpcomingPayload() {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const yearNow = now.getUTCFullYear();
  const cutoffRecent = new Date(now.getTime() - 30 * 86400000).toISOString().slice(0, 10);

  // Build catalog index for cross-matching ("availableInCatalog")
  const catalogIndex = new Map();
  const portalRecent = [];
  const collectCatalogItems = (list, defaultKind) => {
    (Array.isArray(list) ? list : []).forEach((it) => {
      if (!it || !it.id || !it.title) return;
      const key = normUpcomingTitle(it.title);
      if (key && !catalogIndex.has(key)) {
        catalogIndex.set(key, {
          id: String(it.id),
          kind: it.kind || defaultKind || "movie"
        });
      }
      const rel = String(it.releaseDate || "").slice(0, 10);
      if (rel && rel >= cutoffRecent) {
        portalRecent.push({
          id: "cat_" + String(it.id),
          title: String(it.title),
          kind: (it.kind === "series" || it.kind === "serie") ? "series" : "movie",
          releaseDate: rel,
          dateLabel: formatEsDateLabel(rel, todayStr),
          platform: "En Marianflix",
          synopsis: String(it.synopsis || ""),
          poster: String(it.poster || ""),
          backdrop: String(it.backdrop || it.poster || ""),
          genres: Array.isArray(it.genres) ? it.genres.slice(0, 4) : [],
          score: String(it.score || ""),
          availableInCatalog: true,
          catalogId: String(it.id)
        });
      }
    });
  };

  const tvDates = [];
  for (let d = 0; d < 7; d++) {
    tvDates.push(new Date(now.getTime() + d * 86400000).toISOString().slice(0, 10));
  }

  const tasks = [
    fetchExternalJson(`https://cinemeta-catalogs.strem.io/year/catalog/movie/year/genre=${yearNow}.json`),
    fetchExternalJson(`https://cinemeta-catalogs.strem.io/year/catalog/series/year/genre=${yearNow}.json`),
    fetchExternalJson(`https://cinemeta-catalogs.strem.io/year/catalog/movie/year/genre=${yearNow + 1}.json`),
    fetchExternalJson(`https://cinemeta-catalogs.strem.io/year/catalog/series/year/genre=${yearNow + 1}.json`),
    ...tvDates.map((dt) => fetchExternalJson(`https://api.tvmaze.com/schedule/web?date=${dt}`, 6000))
  ];
  if (magis.session && magis.session.ready) {
    tasks.push(fetchShelve(SHELF_IDS.movies["2026"] || 76264, 1, 100, "movie", "2026"));
    tasks.push(fetchShelve(SHELF_IDS.series["2026"] || 76237, 1, 100, "series", "2026"));
  }

  const resAll = await Promise.all(tasks);
  const cmMovie1 = resAll[0];
  const cmSeries1 = resAll[1];
  const cmMovie2 = resAll[2];
  const cmSeries2 = resAll[3];
  const tvResults = resAll.slice(4, 4 + tvDates.length);
  const shelveRes = resAll.slice(4 + tvDates.length);

  shelveRes.forEach((sr, idx) => {
    if (sr && Array.isArray(sr.items)) collectCatalogItems(sr.items, idx === 0 ? "movie" : "series");
  });

  const merged = new Map();
  const upsert = (item) => {
    if (!item || !item.title || !item.poster) return;
    const key = normUpcomingTitle(item.title) + "|" + item.kind;
    const catHit = catalogIndex.get(normUpcomingTitle(item.title));
    if (catHit) {
      item.availableInCatalog = true;
      item.catalogId = catHit.id;
    }
    const prev = merged.get(key);
    if (!prev || (!prev.availableInCatalog && item.availableInCatalog) || (!prev.releaseDate && item.releaseDate)) {
      merged.set(key, item);
    }
  };

  portalRecent.forEach(upsert);

  const handleCinemeta = (data, kind) => {
    const metas = (data && Array.isArray(data.metas)) ? data.metas : [];
    metas.forEach((m) => {
      if (!m || !m.name || !m.poster) return;
      const rel = m.released ? String(m.released).slice(0, 10) : "";
      const isFutureOrTba = !rel || rel >= todayStr;
      const isRecent = rel && rel >= cutoffRecent;
      if (!isFutureOrTba && !isRecent) return;
      upsert({
        id: String(m.id || ("cm_" + normUpcomingTitle(m.name))),
        title: String(m.name),
        kind,
        releaseDate: rel,
        dateLabel: formatEsDateLabel(rel, todayStr),
        platform: isFutureOrTba ? (rel ? "Próximo Estreno" : "Próximamente") : "Estreno Reciente",
        synopsis: String(m.description || ""),
        poster: String(m.poster || ""),
        backdrop: String(m.background || m.poster || ""),
        genres: Array.isArray(m.genres) ? m.genres.slice(0, 4) : [],
        score: m.imdbRating ? String(m.imdbRating) : "",
        availableInCatalog: false,
        catalogId: ""
      });
    });
  };
  handleCinemeta(cmMovie1, "movie");
  handleCinemeta(cmMovie2, "movie");
  handleCinemeta(cmSeries1, "series");
  handleCinemeta(cmSeries2, "series");

  const allowedChannels = /netflix|disney|apple|prime|amazon|max|hbo|hulu|paramount|peacock|fx|crunchyroll|bbc|movistar|vix|starz|showtime/i;
  tvResults.forEach((arr) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((ep) => {
      const sh = ep && ep._embedded && ep._embedded.show;
      if (!sh || !sh.name) return;
      const lang = String(sh.language || "");
      if (lang && !/english|spanish|portuguese|japanese|korean/i.test(lang)) return;
      const net = (sh.webChannel && sh.webChannel.name) || (sh.network && sh.network.name) || "";
      if (!net || !allowedChannels.test(net)) return;
      const img = sh.image && (sh.image.original || sh.image.medium);
      if (!img) return;
      const rel = String(ep.airdate || "").slice(0, 10);
      const summary = String(sh.summary || "").replace(/<[^>]+>/g, "").trim();
      const sTag = (ep.season && ep.number) ? `T${ep.season} E${ep.number}` : "";
      upsert({
        id: "tvm_" + String(sh.id),
        title: String(sh.name),
        kind: "series",
        releaseDate: rel,
        dateLabel: formatEsDateLabel(rel, todayStr) + (sTag ? ` • ${sTag}` : ""),
        platform: net,
        synopsis: summary,
        poster: String(img).replace(/^http:/i, "https:"),
        backdrop: String(img).replace(/^http:/i, "https:"),
        genres: Array.isArray(sh.genres) ? sh.genres.slice(0, 4) : [],
        score: (sh.rating && sh.rating.average) ? String(sh.rating.average) : "",
        availableInCatalog: false,
        catalogId: ""
      });
    });
  });

  // Sort: dated future (soonest first), then dated recent (newest first), then TBA
  const list = Array.from(merged.values()).sort((a, b) => {
    const aFut = a.releaseDate && a.releaseDate >= todayStr;
    const bFut = b.releaseDate && b.releaseDate >= todayStr;
    if (aFut && !bFut) return -1;
    if (!aFut && bFut) return 1;
    if (aFut && bFut) return a.releaseDate.localeCompare(b.releaseDate);
    if (a.releaseDate && !b.releaseDate) return -1;
    if (!a.releaseDate && b.releaseDate) return 1;
    if (a.releaseDate && b.releaseDate) return b.releaseDate.localeCompare(a.releaseDate);
    return (parseFloat(b.score) || 0) - (parseFloat(a.score) || 0);
  });

  return { updatedAt: Date.now(), today: todayStr, items: list.slice(0, 90) };
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || "/";
  const livePool = getLocalTvPlusChannels();
  const reqOrigin = getRequestOrigin(req);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Private-Network": "true"
    });
    return res.end();
  }

  // API: Upcoming Movies & Series Releases (Cinemeta + TVMaze + Portal 2026)
  if (pathname === "/api/upcoming") {
    const nowMs = Date.now();
    if (upcomingCache.payload && (nowMs - upcomingCache.at) < UPCOMING_CACHE_TTL_MS) {
      return sendJson(res, 200, upcomingCache.payload);
    }
    return buildUpcomingPayload()
      .then((payload) => {
        if (payload && Array.isArray(payload.items) && payload.items.length) {
          upcomingCache = { at: Date.now(), payload };
        }
        sendJson(res, 200, payload);
      })
      .catch((e) => sendJson(res, 500, { error: (e && e.message) || "Error cargando próximos estrenos", items: [] }));
  }

  // Healthcheck for Render & 24/7 uptime monitors
  if (pathname === "/health" || pathname === "/ping") {
    return sendJson(res, 200, {
      ok: true,
      channels: livePool.length,
      mirrorGroups: Object.keys(getChannelMirrors()).length,
      uptimeSec: Math.floor(process.uptime())
    });
  }

  // Diagnostic M3U summary (channels, unique groups, repeated tvg-id check, EPG header, mirror groups)
  if (pathname === "/api/m3u-status") {
    const m3uNames = [
      "argentina.m3u",
      "argentina_estable.m3u",
      "playlist.m3u",
      "playlist_estable.m3u",
      "radios.m3u",
      "vod.m3u"
    ];
    const files = {};
    for (const fname of m3uNames) {
      const fp = path.join(__dirname, fname);
      if (!fs.existsSync(fp)) continue;
      const txt = fs.readFileSync(fp, "utf8");
      const firstLine = (txt.split(/\r?\n/)[0] || "").trim();
      const entries = txt.match(/^#EXTINF[^\n]*/gm) || [];
      const groups = new Set();
      const ids = new Set();
      let repeatedIds = 0;
      for (const e of entries) {
        const g = /group-title=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/.exec(e);
        if (g) groups.add(g[1] !== undefined ? g[1] : (g[2] !== undefined ? g[2] : g[3]));
        const i = /tvg-id=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/.exec(e);
        const idVal = i && (i[1] !== undefined ? i[1] : (i[2] !== undefined ? i[2] : i[3]));
        if (idVal) {
          if (ids.has(idVal)) repeatedIds += 1;
          else ids.add(idVal);
        }
      }
      files[fname] = {
        channels: entries.length,
        groups: groups.size,
        repeatedIds,
        hasEpgHeader: /x-tvg-url="/i.test(firstLine)
      };
    }
    return sendJson(res, 200, {
      ok: true,
      mirrorGroups: Object.keys(getChannelMirrors()).length,
      dnsFallbackHits: proxyStats.dnsFallbackHits,
      mirrorFailovers: proxyStats.mirrorFailovers,
      files,
      uptimeSec: Math.floor(process.uptime())
    });
  }

  // Diagnostic telemetry: DNS DoH rescue status, proxy stats, and mirror health/quarantine summary
  if (pathname === "/api/diagnostics") {
    const now = Date.now();
    const dohHosts = [];
    for (const [host, entry] of dohRescuedHosts.entries()) {
      dohHosts.push({
        host,
        ip: entry.ip,
        ageSec: Math.round((now - entry.at) / 1000)
      });
    }
    const mirrors = [];
    for (const [key, state] of mirrorHealth.entries()) {
      const mList = state && state.mirrors ? Object.entries(state.mirrors) : [];
      const quarantined = mList.filter(([, m]) => m && m.failUntil > now).length;
      mirrors.push({
        key,
        activeMirror: (state.activeIdx || 0) + 1,
        lastMs: state.lastMs || 0,
        quarantined,
        updatedAgeSec: Math.round((now - (state.updatedAt || now)) / 1000),
        servers: mList.map(([idx, m]) => ({
          server: Number(idx) + 1,
          okCount: m.okCount || 0,
          failCount: m.failCount || 0,
          lastMs: m.lastMs || 0,
          quarantinedSec: m.failUntil > now ? Math.ceil((m.failUntil - now) / 1000) : 0,
          lastErr: m.lastErr || ""
        }))
      });
    }
    return sendJson(res, 200, {
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      channels: livePool.length,
      mirrorGroups: Object.keys(getChannelMirrors()).length,
      proxyStats: Object.assign({}, proxyStats),
      dns: {
        mode: dnsx.mode(),
        providers: Array.isArray(dnsx.providers) ? dnsx.providers.length : 0,
        dohRescuedHosts: dohHosts
      },
      mirrors
    });
  }

  // API: Shelve Pagination (v3/getShelveData with real releaseTime!)
  if (pathname === "/api/shelve") {
    const kind = parsed.query.kind === "series" ? "series" : "movies";
    const category = String(parsed.query.category || "Todas").toLowerCase();
    const year = String(parsed.query.year || "Todos");
    const page = parseInt(parsed.query.page, 10) || 1;
    const map = SHELF_IDS[kind] || SHELF_IDS.movies;
    let colId = parsed.query.columnId ? parseInt(parsed.query.columnId, 10) : 0;
    if (!colId) {
      if (year === "2026" && category === "todas") colId = map["2026"];
      else if (category !== "todas" && map[category]) colId = map[category];
      else colId = map["all"];
    }
    const rowLabel = category !== "todas" ? parsed.query.category : (year === "2026" ? "2026" : "");
    return fetchShelve(colId, page, 100, kind === "series" ? "series" : "movie", rowLabel).then((r) => {
      sendJson(res, 200, r);
    });
  }

  // API: Home catalog (featured, movies, series) with 10-min cache + parallel deduplicated v3/getShelveData p1
  if (pathname === "/api/home") {
    const root = parsed.query.root || "movies";
    const page = parseInt(parsed.query.page, 10) || 1;
    const hKey = `${root}:${page}`;
    const hCached = homeMergedCache.get(hKey);
    if (hCached && hCached.items.length > 0 && (Date.now() - hCached.at) < SHELVE_CACHE_TTL_MS) {
      return sendJson(res, 200, { root, pageNum: page, items: hCached.items, cached: true });
    }
    const sortByRelease = (mapObj) => Array.from(mapObj.values()).sort((a, b) => {
      const da = String(a.releaseDate || a.year || "");
      const db = String(b.releaseDate || b.year || "");
      return db.localeCompare(da);
    });

    if (root === "featured") {
      return Promise.all([
        fetchShelve(76264, 1, 100, "movie", "2026"),
        fetchShelve(79105, 1, 100, "movie", "2026"),
        fetchShelve(76237, 1, 100, "series", "2026")
      ]).then((results) => {
        const merged = new Map();
        results.forEach(r => {
          (r.items || []).forEach(it => {
            if (it && it.id && !merged.has(it.id)) merged.set(it.id, it);
          });
        });
        if (merged.size > 0) {
          const sorted = sortByRelease(merged);
          homeMergedCache.set(hKey, { at: Date.now(), items: sorted });
          return sendJson(res, 200, { root, pageNum: page, items: sorted });
        }
        magis.home(root, page, (err, data) => {
          if (err) return sendJson(res, 500, { error: err.message });
          const items = (data && Array.isArray(data.items)) ? data.items : [];
          if (items.length > 0) homeMergedCache.set(hKey, { at: Date.now(), items });
          sendJson(res, 200, data);
        });
      });
    }

    if (root === "movies" || root === "series") {
      const map = SHELF_IDS[root];
      const defKind = root === "series" ? "series" : "movie";
      const homePromise = new Promise((resolve) => {
        magis.home(root, page, (err, data) => resolve(err ? { items: [] } : (data || { items: [] })));
      });
      const tasks = [
        homePromise,
        fetchShelve(map["2026"], 1, 100, defKind, "2026"),
        fetchShelve(map["all"], 1, 100, defKind, "")
      ];
      if (root === "movies" && map["2026_teatrales"]) {
        tasks.push(fetchShelve(map["2026_teatrales"], 1, 100, defKind, "2026"));
      }
      return Promise.all(tasks).then((results) => {
        const homeData = results[0] || { items: [] };
        const shelveResults = results.slice(1);
        const merged = new Map();
        // Add v3/getShelveData items first so exact releaseDate (e.g. 2026-11-18) is preserved
        shelveResults.forEach(r => {
          (r.items || []).forEach(it => {
            if (it && it.id && !merged.has(it.id)) merged.set(it.id, it);
          });
        });
        (homeData.items || []).forEach(it => {
          if (it && it.id && !merged.has(it.id)) merged.set(it.id, it);
        });
        if (merged.size === 0) {
          return sendJson(res, 500, { error: "No se pudo cargar el catálogo desde el portal" });
        }
        const sorted = sortByRelease(merged);
        homeMergedCache.set(hKey, { at: Date.now(), items: sorted });
        return sendJson(res, 200, { root, pageNum: page, items: sorted });
      });
    }

    return magis.home(root, page, (err, data) => {
      if (err) return sendJson(res, 500, { error: err.message });
      sendJson(res, 200, data);
    });
  }

  // API: Search (Portal v3/searchByName + custom M3U VOD normalized merge + 4-tier relevance ranking)
  if (pathname === "/api/search") {
    const q = String(parsed.query.q || "").trim();
    const page = parseInt(parsed.query.page, 10) || 1;
    const normTxt = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "");
    const qLow = q.toLowerCase();
    const qNorm = normTxt(q);
    const qWords = qLow.split(/\s+/).filter(Boolean);
    const scoreSearchTitle = (title) => {
      if (!qLow) return 4;
      const tLow = String(title || "").toLowerCase().trim();
      const tNorm = normTxt(title);
      if (tLow === qLow || (qNorm && tNorm === qNorm)) return 0;
      if (tLow.startsWith(qLow) || (qNorm && tNorm.startsWith(qNorm))) return 1;
      if (tLow.includes(qLow) || (qNorm && tNorm.includes(qNorm))) return 2;
      if (qWords.length > 1 && qWords.every(w => tLow.includes(w))) return 3;
      return 4;
    };
    const sortRanked = (list) => {
      return list.sort((a, b) => {
        const sa = scoreSearchTitle(a && a.title);
        const sb = scoreSearchTitle(b && b.title);
        if (sa !== sb) return sa - sb;
        const da = String((a && (a.releaseDate || a.year)) || "");
        const db = String((b && (b.releaseDate || b.year)) || "");
        return db.localeCompare(da);
      });
    };
    const customHits = (q && Array.isArray(customVodState.items))
      ? customVodState.items.filter(it => {
          const tLow = String(it.title || "").toLowerCase();
          const tNorm = normTxt(it.title);
          return tLow.includes(qLow) || (qNorm.length >= 2 && tNorm.includes(qNorm));
        })
      : [];
    return magis.search(q, page, (err, data) => {
      if (err) {
        if (customHits.length) return sendJson(res, 200, { items: sortRanked(customHits.slice()), total: customHits.length, cached: false });
        return sendJson(res, 500, { error: err.message });
      }
      const items = Array.isArray(data && data.items) ? data.items.slice() : [];
      const seen = new Set(items.map(it => it && it.id));
      customHits.forEach(it => {
        if (it && it.id && !seen.has(it.id)) {
          seen.add(it.id);
          items.push(it);
        }
      });
      sortRanked(items);
      sendJson(res, 200, { items, total: items.length, cached: !!(data && data.cached) });
    });
  }

  // API: Detail
  if (pathname === "/api/detail") {
    const id = parsed.query.id || "";
    return magis.detail(id, (err, data) => {
      if (err) return sendJson(res, 500, { error: err.message });
      sendJson(res, 200, data);
    });
  }

  // API: Live Categories (all Mariantv_plus categories + Marianflix Portal categories, 3.5s timeout so it NEVER hangs!)
  if (pathname === "/api/live-categories") {
    let sent = false;
    const baseMerged = [
      { id: "__ALL_MERGED__", name: "Todos (Fusión)" },
      { id: "__ARGENTINA__", name: "Argentina" },
      { id: "__LOCAL_CAT__:Radios Argentina", name: "Radios Argentina (FM/AM)" },
      { id: "__LOCAL_CAT__:Películas", name: "Películas" },
      { id: "__LOCAL_CAT__:Series", name: "Series" },
      { id: "__LOCAL_CAT__:Deportes", name: "Deportes" },
      { id: "__LOCAL_CAT__:Infantil", name: "Infantil" },
      { id: "__LOCAL_CAT__:Noticias", name: "Noticias" },
      { id: "__LOCAL_CAT__:Documentales y Cultura", name: "Documentales y Cultura" },
      { id: "__LOCAL_CAT__:Entretenimiento", name: "Entretenimiento" },
      { id: "__LOCAL_CAT__:Música", name: "Música" },
      { id: "__LOCAL_CAT__:TV Abierta", name: "TV Abierta" },
      { id: "__MARIANTV__", name: "MarianTV+ (Directo)" }
    ];
    const blockedPortalCats = /^(venezuela|colombia|ecuador|chile|m[eé]xico|per[uú]|bolivia|uruguay|paraguay|panam[aá]|puerto rico|espa[nñ]a|costa rica|estados unidos|centroam[eé]rica|honduras|el salvador|rep[uú]blica dominicana|brasil|brazil|guatemala|nicaragua|cuba|canada|canad[aá]|pluto\s*tv|plex\s*tv|samsung\s*tv\s*plus)$/i;
    const finish = (cats) => {
      if (sent) return;
      sent = true;
      const merged = [...baseMerged];
      const seenNames = new Set(merged.map(m => m.name.toLowerCase()));
      (cats || []).forEach(c => {
        const cname = c.name === "ChannelList" ? "Portal Todos" : String(c.name || "").trim();
        if (!cname || blockedPortalCats.test(cname)) return;
        if (String(c.id) !== "76182" && !merged.some(m => String(m.id) === String(c.id))) {
          const label = seenNames.has(cname.toLowerCase()) ? `${cname} (Portal)` : cname;
          seenNames.add(label.toLowerCase());
          merged.push({ id: String(c.id), name: label });
        }
      });
      sendJson(res, 200, { categories: merged });
    };
    const t = setTimeout(() => finish([]), 3500);
    return magis.getLiveCategories((err, cats) => {
      clearTimeout(t);
      finish(cats);
    });
  }

  // API: M3U Playlist Export for Roku / Smart TV M3U Players (serves verified live playlists first!)
  if (
    pathname === "/api/playlist.m3u" || pathname === "/playlist.m3u" ||
    pathname === "/api/playlist_estable.m3u" || pathname === "/playlist_estable.m3u" ||
    pathname === "/api/argentina.m3u" || pathname === "/argentina.m3u" ||
    pathname === "/api/argentina_estable.m3u" || pathname === "/argentina_estable.m3u" ||
    pathname === "/api/sudamerica.m3u" || pathname === "/sudamerica.m3u" ||
    pathname === "/api/sudamerica_estable.m3u" || pathname === "/sudamerica_estable.m3u"
  ) {
    const onlyArg = pathname.includes("argentina") || String(parsed.query.country || "").toLowerCase() === "ar";
    const onlySa = pathname.includes("sudamerica");
    const isStableFile = pathname.includes("_estable.m3u");
    const proxyMode = String(parsed.query.proxy || "").toLowerCase();
    const useProxyExport = proxyMode === "1" || proxyMode === "smart";
    const proto = (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
    const reqHost = req.headers.host || ("localhost:" + PORT);
    const origin = `${proto}://${reqHost}`;

    const needsSmartProxyUrl = (u, ua, ref) => {
      if (ua || ref || /^http:\/\//i.test(u)) return true;
      try {
        const p = new URL(u);
        if (p.port && p.port !== "443" && p.port !== "80") return true;
      } catch (_) {}
      return false;
    };

    const rewriteM3uBodyToProxy = (rawM3u, smartOnly) => {
      const lines = String(rawM3u || "").split(/\r?\n/);
      let pendingUa = "";
      let pendingRef = "";
      return lines.map((line) => {
        const t = line.trim();
        if (t.startsWith("#EXTINF")) {
          const mUa = /http-user-agent="([^"]*)"/i.exec(t);
          const mRef = /http-referrer="([^"]*)"/i.exec(t);
          pendingUa = mUa ? mUa[1] : "";
          pendingRef = mRef ? mRef[1] : "";
          return line;
        }
        if (t.startsWith("#EXTVLCOPT:http-user-agent=")) {
          pendingUa = t.slice("#EXTVLCOPT:http-user-agent=".length).trim();
          return line;
        }
        if (t.startsWith("#EXTVLCOPT:http-referrer=")) {
          pendingRef = t.slice("#EXTVLCOPT:http-referrer=".length).trim();
          return line;
        }
        if (t && !t.startsWith("#") && /^https?:\/\//i.test(t)) {
          let outUrl = t;
          if (!smartOnly || needsSmartProxyUrl(t, pendingUa, pendingRef)) {
            outUrl = `${origin}/api/live-proxy/m3u8?u=${encodeURIComponent(b64uEncode(t))}`;
            if (pendingUa) outUrl += `&ua=${encodeURIComponent(b64uEncode(pendingUa))}`;
            if (pendingRef) outUrl += `&ref=${encodeURIComponent(b64uEncode(pendingRef))}`;
          }
          pendingUa = "";
          pendingRef = "";
          return outUrl;
        }
        if (!t) { pendingUa = ""; pendingRef = ""; }
        return line;
      }).join("\n");
    };

    const staticFileName = isStableFile
      ? ((onlyArg || onlySa) ? "argentina_estable.m3u" : "playlist_estable.m3u")
      : ((onlyArg || onlySa) ? "argentina.m3u" : "playlist.m3u");
    const outFileName = (onlyArg || onlySa) ? "marianflix_argentina.m3u" : "marianflix_tv.m3u";
    const staticFile = path.join(__dirname, staticFileName);
    if (fs.existsSync(staticFile)) {
      const rawVerified = fs.readFileSync(staticFile, "utf8");
      const verifiedBody = useProxyExport ? rewriteM3uBodyToProxy(rawVerified, proxyMode === "smart") : rawVerified;
      res.writeHead(200, {
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Disposition": `inline; filename="${outFileName}"`,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": useProxyExport ? "no-store" : "public, max-age=300"
      });
      return res.end(verifiedBody);
    }
    const classifyArgSub = (ch) => {
      const t = String(ch.name || ch.title || "").toLowerCase();
      const c = String(ch.category || "").toLowerCase();
      const txt = t + " " + c;
      if (/deport|sport|espn|tyc|fox sport|tnt sport|dsports|directv sport|futbol|fútbol|deportv|garag|motor/.test(txt)) return "Argentina - Deportes";
      if (/notic|news|todo noticias|\btn\b|c5n|a24|canal 26|cr[oó]nica|ln\+|la naci[oó]n|ip noticias|cnn|infobae/.test(txt)) return "Argentina - Noticias";
      if (/infantil|kids|disney|cartoon|nick|paka\s?paka|discovery kids|boomerang|toons|anime|plim plim/.test(txt)) return "Argentina - Infantil";
      if (/cine|movie|film|hbo|tnt\b|space\b|axn|warner|universal|star channel|sony|amc|volver|cine\.ar|cinear|serie/.test(txt)) return "Argentina - Cine y Series";
      if (/document|cultura|ciencia|discovery|nat\s?geo|history|encuentro|animal planet|tec\s?tv|el gourmet/.test(txt)) return "Argentina - Documentales";
      if (/m[uú]sic|radio|mtv|htv|quiero|cm el canal|fm\s?\d|am\s?\d|vorterix|mitre|radio 10|aspen|la 100|urbana/.test(txt)) return "Argentina - Musica y Radio";
      if (/\bel trece\b|\beltrece\b|\btelefe\b|\bam[eé]rica|\bel nueve\b|\bcanal 9\b|\btv p[uú]blica\b|\bnet tv\b|\bbravo tv\b|\bciudad\b|\bmagazine\b/.test(t)) return "Argentina - Aire y Nacional";
      return "Argentina - Regional";
    };
    const argPriority = (ch) => {
      const t = String(ch.name || ch.title || "").toLowerCase();
      const keys = ["el trece", "eltrece", "telefe", "america", "américa", "el nueve", "canal 9", "tv publica", "tv pública", "tn ", "todo noticias", "a24", "c5n", "canal 26", "cronica", "crónica", "ln+", "net tv", "espn", "tnt sport", "tyc sport", "fox sport"];
      for (let i = 0; i < keys.length; i++) {
        if (t.includes(keys[i])) return i;
      }
      return 100;
    };
    const isAdultCh = (ch) => {
      const txt = (String(ch.category || "") + " " + String(ch.name || ch.title || "")).toLowerCase();
      if (txt.includes("adult swim") || txt.includes("venus media")) return false;
      return /\b(xxx|porno?|playboy|penthouse|hustler|brazzers|sextreme|dorcel|adulto|\+18|18\+)\b/.test(txt);
    };
    const cleanAttr = (s) => String(s || "").replace(/["\r\n]/g, " ").trim();
    const saCats = new Set(["argentina", "uruguay", "chile", "paraguay", "bolivia", "perú", "peru", "ecuador", "colombia", "venezuela"]);

    let list = livePool.filter(c => c && c.streamUrl && /^https?:\/\//i.test(c.streamUrl) && !isAdultCh(c));
    if (onlyArg) {
      list = list.filter(c => String(c.category || "").toLowerCase() === "argentina");
      list.sort((a, b) => argPriority(a) - argPriority(b));
    } else if (onlySa) {
      list = list.filter(c => saCats.has(String(c.category || "").toLowerCase()));
    } else {
      const argChs = list.filter(c => String(c.category || "").toLowerCase() === "argentina").sort((a, b) => argPriority(a) - argPriority(b));
      const restChs = list.filter(c => String(c.category || "").toLowerCase() !== "argentina");
      list = [...argChs, ...restChs];
    }

    const lines = ["#EXTM3U"];
    list.forEach((ch, idx) => {
      const name = cleanAttr(ch.name || ch.title || `Canal ${idx + 1}`).replace(/,/g, " ");
      const logo = cleanAttr(ch.logo || ch.poster || "");
      const rawCat = String(ch.category || "TV en Vivo");
      const group = rawCat.toLowerCase() === "argentina" ? classifyArgSub(ch) : cleanAttr(rawCat);
      const id = cleanAttr(ch.id || `ch_${idx + 1}`);
      lines.push(`#EXTINF:-1 tvg-id="${id}" tvg-name="${name}" tvg-logo="${logo}" group-title="${group}",${name}`);
      lines.push(ch.streamUrl);
    });
    const rawBody = lines.join("\n") + "\n";
    const body = useProxyExport ? rewriteM3uBodyToProxy(rawBody, proxyMode === "smart") : rawBody;
    res.writeHead(200, {
      "Content-Type": "audio/x-mpegurl; charset=utf-8",
      "Content-Disposition": `inline; filename="${outFileName}"`,
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": useProxyExport ? "no-store" : "public, max-age=300"
    });
    return res.end(body);
  }

  // API: Live Channels by Category (merged Mariantv_plus + Marianflix Portal, never hangs!)
  if (pathname === "/api/live-channels") {
    const rawCol = String(parsed.query.columnId || "__ALL_MERGED__");
    if (rawCol === "__ARGENTINA__") {
      const localArg = livePool.filter(c => c.category.toLowerCase() === "argentina");
      return sendJson(res, 200, { channels: localArg });
    }
    if (rawCol === "__SUDAMERICA__") {
      return sendJson(res, 200, {
        channels: livePool.filter(c => {
          const lc = String(c.category || "").toLowerCase();
          return lc === "argentina" || lc === "radios argentina";
        })
      });
    }
    if (rawCol.startsWith("__LOCAL_CAT__:")) {
      const targetCat = rawCol.slice("__LOCAL_CAT__:".length).toLowerCase();
      return sendJson(res, 200, {
        channels: livePool.filter(c => c.category.toLowerCase() === targetCat)
      });
    }
    if (rawCol === "__MARIANTV__") {
      return sendJson(res, 200, { channels: livePool });
    }
    const colId = (rawCol === "__ALL_MERGED__" || rawCol === "76182") ? 76182 : (parseInt(rawCol, 10) || 76182);
    let sent = false;
    const finish = (chs) => {
      if (sent) return;
      sent = true;
      const portalList = Array.isArray(chs) ? chs : [];
      if (rawCol === "__ALL_MERGED__" || rawCol === "76182") {
        const out = [...livePool];
        const seen = new Set(out.map(c => c.channelCode));
        let nextNum = out.reduce((m, c) => Math.max(m, c.number || 100), 100) + 1;
        portalList.forEach(p => {
          const code = String(p.channelCode || p.id || "");
          if (code && !seen.has(code)) {
            seen.add(code);
            out.push(Object.assign({}, p, { index: nextNum, number: nextNum }));
            nextNum++;
          }
        });
        return sendJson(res, 200, { channels: out });
      }
      sendJson(res, 200, { channels: portalList });
    };
    const t = setTimeout(() => finish([]), 3500);
    return magis.getLiveChannels(colId, 1, 250, (err, chs) => {
      clearTimeout(t);
      finish(chs);
    });
  }

  // API: Session Status & Resilience Controls (shared by Web & Roku)
  if (pathname === "/api/session-status") {
    const st = magis.seedStatus ? magis.seedStatus() : {};
    const lastErr = (magis.session && magis.session.lastError) || "";
    const isActuallyReady = !!(magis.session && magis.session.ready && magis.session.userId && magis.session.userToken);
    return sendJson(res, 200, {
      ready: isActuallyReady,
      usesSeed: !!(magis.session && magis.session.usesSeed),
      lastError: lastErr,
      seedStatus: st,
      manualProxyUrl: magis.getManualProxy ? magis.getManualProxy() : "",
      customM3uUrl: customVodState.m3uUrl || "",
      customVodCount: (customVodState.items || []).length
    });
  }

  // API: Configure Manual HTTP Proxy (GET or POST, shared for Web & Roku)
  if (pathname === "/api/manual-proxy") {
    if (req.method === "GET") {
      const proxyUrl = String(parsed.query.proxyUrl || "").trim();
      magis.setManualProxy(proxyUrl);
      saveProxyConfig(proxyUrl);
      magis.ensureSession(() => {});
      return sendJson(res, 200, { ok: true, manualProxyUrl: proxyUrl });
    }
    if (req.method === "POST") {
      return readJsonBody(req, (err, data) => {
        if (err) return sendJson(res, 400, { error: "JSON inválido" });
        const proxyUrl = String(data.proxyUrl || "").trim();
        magis.setManualProxy(proxyUrl);
        saveProxyConfig(proxyUrl);
        magis.ensureSession(() => {});
        sendJson(res, 200, { ok: true, manualProxyUrl: proxyUrl });
      });
    }
  }

  // API: Test Manual HTTP Proxy connectivity (CONNECT / TCP latency check)
  if (pathname === "/api/test-proxy" && req.method === "POST") {
    return readJsonBody(req, (err, data) => {
      if (err) return sendJson(res, 400, { error: "JSON inválido" });
      const raw = String(data.proxyUrl || "").trim();
      if (!raw) return sendJson(res, 400, { ok: false, error: "Ingresá una URL de proxy primero" });
      let p;
      try { p = url.parse(raw.includes("://") ? raw : ("http://" + raw)); } catch (_) {
        return sendJson(res, 400, { ok: false, error: "Formato de proxy inválido" });
      }
      const pHost = p.hostname;
      const pPort = parseInt(p.port, 10) || 8080;
      const t0 = Date.now();
      let done = false;
      const finish = (ok, msg) => {
        if (done) return;
        done = true;
        sendJson(res, 200, { ok, ms: Date.now() - t0, message: msg });
      };
      const hdrs = { Host: "www.google.com:443" };
      if (p.auth) hdrs["Proxy-Authorization"] = "Basic " + Buffer.from(p.auth).toString("base64");
      const reqTest = http.request({ host: pHost, port: pPort, method: "CONNECT", path: "www.google.com:443", headers: hdrs });
      reqTest.setTimeout(6000, () => { try { reqTest.destroy(); } catch (_) {} finish(false, "Timeout (6s) — el proxy no responde"); });
      reqTest.on("error", (e) => finish(false, "Error de red: " + e.message));
      reqTest.on("connect", (pRes, sock) => {
        try { sock.destroy(); } catch (_) {}
        if (pRes.statusCode === 200) finish(true, `Proxy conectado correctamente (${Date.now() - t0} ms)`);
        else finish(false, `El proxy respondió HTTP ${pRes.statusCode}`);
      });
      reqTest.end();
    });
  }

  // API: Force Refresh Seeds now (GET or POST, bounded 8s timeout so browser never hits AbortError)
  if (pathname === "/api/refresh-seeds") {
    let sent = false;
    const finish = (err) => {
      if (sent) return;
      sent = true;
      const lastErr = (err && err.message) || (magis.session && magis.session.lastError) || "";
      const hasFatalErr = /portal100024|portal200001|aaa100027|aaa100028|socket hang up|timeout|sin semilla|rechaz/i.test(lastErr);
      const isReady = !err && !!(magis.session && magis.session.ready && !hasFatalErr);
      sendJson(res, 200, {
        ok: isReady,
        ready: isReady,
        error: lastErr,
        seedStatus: magis.seedStatus ? magis.seedStatus() : {}
      });
    };
    const timer = setTimeout(() => finish(new Error((magis.session && magis.session.lastError) || "Tiempo de espera agotado conectando al portal")), 14000);
    return magis.forceRefreshSeeds((err) => {
      clearTimeout(timer);
      finish(err);
    });
  }

  // API: Set Manual Session (user-provided sn, userId, userToken)
  if (pathname === "/api/manual-session" && req.method === "POST") {
    return readJsonBody(req, (err, data) => {
      if (err) return sendJson(res, 400, { error: "JSON inválido" });
      const ok = magis.setManualSession(data.sn, data.userId, data.userToken);
      if (!ok) return sendJson(res, 400, { error: "Completá sn, userId y userToken" });
      sendJson(res, 200, { ok: true, ready: true });
    });
  }

  // API: Custom VOD M3U Playlist (Películas / Series propias para Web y Roku)
  if (pathname === "/api/custom-vod") {
    if (req.method === "POST") {
      return readJsonBody(req, (err, data) => {
        if (err) return sendJson(res, 400, { error: "JSON inválido" });
        const m3uUrl = String(data.m3uUrl || "").trim();
        if (!m3uUrl) {
          customVodState = { m3uUrl: "", items: [] };
          saveCustomVod();
          return sendJson(res, 200, { ok: true, items: [], m3uUrl: "" });
        }
        return magis.fetchM3u(m3uUrl, (fErr, raw) => {
          if (fErr || !raw) return sendJson(res, 400, { error: (fErr && fErr.message) || "No se pudo descargar la lista M3U" });
          const parsedList = magis.parseM3u(raw) || [];
          const items = parsedList.filter(x => x && x.streamUrl).slice(0, 1500).map((x, idx) => ({
            id: "custom_" + (idx + 1),
            title: String(x.title || x.name || ("Video " + (idx + 1))),
            kind: /s\d+e\d+|temporada|episodio|serie|cap/i.test(String(x.title || x.category || "")) ? "series" : "movie",
            year: "2026",
            score: "8.5",
            genres: [String(x.category || "Lista Propia")],
            synopsis: "Título cargado desde tu lista VOD M3U propia.",
            poster: String(x.poster || x.logo || ""),
            backdrop: String(x.poster || x.logo || ""),
            streamUrl: String(x.streamUrl)
          }));
          customVodState = { m3uUrl, items };
          saveCustomVod();
          sendJson(res, 200, { ok: true, m3uUrl, count: items.length, items });
        });
      });
    }
    return sendJson(res, 200, { m3uUrl: customVodState.m3uUrl || "", items: customVodState.items || [] });
  }

  // API: Resolve VOD (Movie / Series Episode) - supports Custom VOD M3U + Portal TS/HLS
  if (pathname === "/api/resolve-vod") {
    const id = parsed.query.id || "";
    const seriesId = parsed.query.seriesId || "";
    if (String(id).startsWith("custom_")) {
      const found = (customVodState.items || []).find(x => x.id === id);
      if (!found) return sendJson(res, 404, { error: "Título no encontrado en tu lista propia" });
      const u = found.streamUrl;
      const isHls = /\.m3u8(\?|$)/i.test(u);
      const isMp4 = /\.(mp4|webm|mkv)(\?|$)/i.test(u);
      return sendJson(res, 200, {
        title: found.title,
        format: isHls ? "hls" : (isMp4 ? "mp4" : "ts"),
        hlsUrl: isHls ? `/api/proxy?url=${encodeURIComponent(u)}` : "",
        streamUrl: `/api/proxy?url=${encodeURIComponent(u)}`,
        duration: 0,
        audioTracks: [{ index: 0, lang: "es" }],
        subtitles: []
      });
    }
    const qualityPref = String(parsed.query.quality || "auto").trim().toLowerCase();
    const trackIdxRaw = parsed.query.trackIndex !== undefined ? parseInt(parsed.query.trackIndex, 10) : -1;
    const wantsHighRes = qualityPref === "2160" || qualityPref === "4k" || qualityPref === "1440" || qualityPref === "2k";
    const resolveOpts = { hevc: wantsHighRes, uhd: wantsHighRes, quality: qualityPref };
    if (!Number.isNaN(trackIdxRaw) && trackIdxRaw >= 0) resolveOpts.trackIndex = trackIdxRaw;
    return magis.resolve(id, seriesId, resolveOpts, async (err, pb) => {
      if (err) return sendJson(res, 500, { error: err.message });
      const ext = pb.url.toLowerCase().endsWith(".mp4") ? "mp4" : "ts";
      const tsInfo = ext === "ts" ? await probeTsInfo(pb.url, pb.headers) : { totalLen: 0, audioPids: [] };
      const durationSec = Number(pb.duration) > 30 ? Number(pb.duration) : 5400;
      const token = registerStream(pb.url, pb.headers, false, {
        totalLen: tsInfo.totalLen,
        audioPids: tsInfo.audioPids,
        patPacket: tsInfo.patPacket,
        pmtPacket: tsInfo.pmtPacket,
        durationSec
      });
      const subs = (pb.subtitles || []).map((s) => ({
        lang: s.lang,
        url: "/api/sub?url=" + encodeURIComponent(s.url),
        format: s.format || "srt"
      }));
      const rawLangs = String(pb.audio || "").split(/[,;/|]/).map(s => s.trim()).filter(Boolean);
      const trackCount = Math.max(rawLangs.length, tsInfo.audioPids.length, 1);
      const audioTracks = [];
      for (let i = 0; i < trackCount; i++) {
        audioTracks.push({
          index: i,
          lang: rawLangs[i] || (i === 0 ? "es" : "en"),
          pid: tsInfo.audioPids[i] || 0
        });
      }
      sendJson(res, 200, {
        streamUrl: `/api/stream/${token}.${ext}`,
        hlsUrl: (ext === "ts" && tsInfo.totalLen > 188000) ? `/api/vod-hls/${token}/index.m3u8` : "",
        format: ext,
        mime: pb.mime,
        codec: pb.codec,
        quality: pb.quality,
        selectedTrack: pb.selectedTrack || null,
        trackIndex: pb.trackIndex || 0,
        duration: durationSec,
        audio: pb.audio,
        audioTracks,
        availableTracks: pb.availableTracks || [],
        subtitles: subs,
        name: pb.name
      });
    });
  }

  // API: Resolve Live TV Channel
  if (pathname === "/api/resolve-live") {
    const code = parsed.query.code || "";
    return magis.resolveLive(code, (err, pb) => {
      if (err) return sendJson(res, 500, { error: err.message });
      const token = registerStream(pb.url, pb.headers, true);
      sendJson(res, 200, {
        streamUrl: `/api/hls/${token}/index.m3u8`,
        format: "m3u8",
        name: pb.name
      });
    });
  }

  // API: Direct HLS Redirect for Roku Video node resolving portal Live TV channels
  if (pathname === "/api/resolve-live-m3u8") {
    const code = parsed.query.code || "";
    return magis.resolveLive(code, (err, pb) => {
      if (err) {
        res.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
        return res.end(err.message);
      }
      const token = registerStream(pb.url, pb.headers, true);
      res.writeHead(302, {
        Location: `/api/hls/${token}/index.m3u8`,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      });
      return res.end();
    });
  }

  // API: Dedicated Argentine Official FM/AM Radios M3U Playlist
  if (pathname === "/radios.m3u" || pathname === "/api/radios.m3u") {
    const radiosFile = path.join(__dirname, "radios.m3u");
    const body = fs.existsSync(radiosFile) ? fs.readFileSync(radiosFile, "utf8") : "#EXTM3U\n";
    res.writeHead(200, {
      "Content-Type": "audio/x-mpegurl; charset=utf-8",
      "Content-Disposition": 'inline; filename="marianflix_radios_ar.m3u"',
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300"
    });
    return res.end(body);
  }

  // API: Dedicated Movies & Series VOD M3U Playlist (Public-Domain Archive.org + Custom VOD M3U)
  if (pathname === "/vod.m3u" || pathname === "/api/vod.m3u") {
    const vodFile = path.join(__dirname, "vod.m3u");
    let body = fs.existsSync(vodFile) ? fs.readFileSync(vodFile, "utf8") : "#EXTM3U\n";
    if (Array.isArray(customVodState.items) && customVodState.items.length) {
      const extraLines = [];
      for (const it of customVodState.items) {
        if (!it || !it.streamUrl) continue;
        const t = String(it.title || "Video").replace(/["\r\n,]/g, " ").trim();
        const logo = String(it.poster || "").replace(/["\r\n]/g, " ").trim();
        const grp = it.kind === "series" ? "Series - Lista Propia" : "Películas - Lista Propia";
        extraLines.push(`#EXTINF:-1 tvg-id="${String(it.id || t)}" tvg-name="${t}" tvg-logo="${logo}" group-title="${grp}",${t}`);
        extraLines.push(it.streamUrl);
      }
      if (extraLines.length) body = body.trimEnd() + "\n" + extraLines.join("\n") + "\n";
    }
    res.writeHead(200, {
      "Content-Type": "audio/x-mpegurl; charset=utf-8",
      "Content-Disposition": 'inline; filename="marianflix_vod.m3u"',
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300"
    });
    return res.end(body);
  }

  // API: Multi-Mirror Auto-Failover Live Channel Endpoint (emits absolute URLs for Apex/Roku + per-mirror quarantine)
  if (pathname.startsWith("/api/ch/") && pathname.endsWith("/index.m3u8")) {
    const key = decodeURIComponent(pathname.slice("/api/ch/".length, -"/index.m3u8".length)).trim();
    const mirrorsMap = getChannelMirrors();
    const entry = mirrorsMap[key];
    if (!entry || !Array.isArray(entry.mirrors) || !entry.mirrors.length) {
      res.writeHead(404, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      return res.end("Unknown channel mirror key");
    }
    proxyStats.mirrorRequests += 1;
    const now = Date.now();
    let chHealth = mirrorHealth.get(key);
    if (!chHealth) {
      chHealth = { activeIdx: 0, updatedAt: 0, lastMs: 0, mirrors: {} };
      mirrorHealth.set(key, chHealth);
    }
    const getMirrorStat = (idx) => {
      if (!chHealth.mirrors[idx]) {
        chHealth.mirrors[idx] = { failUntil: 0, failCount: 0, okCount: 0, lastMs: 0, lastOkAt: 0, lastErr: "" };
      }
      return chHealth.mirrors[idx];
    };

    const healthyOrder = [];
    const quarantinedOrder = [];
    const stickyIdx = (chHealth.updatedAt && (now - chHealth.updatedAt) < MIRROR_STICKY_MS && chHealth.activeIdx < entry.mirrors.length)
      ? chHealth.activeIdx
      : -1;
    if (stickyIdx >= 0 && getMirrorStat(stickyIdx).failUntil <= now) {
      healthyOrder.push(stickyIdx);
    }
    for (let i = 0; i < entry.mirrors.length; i++) {
      if (i === stickyIdx) continue;
      const st = getMirrorStat(i);
      if (st.failUntil > now) quarantinedOrder.push({ idx: i, failUntil: st.failUntil });
      else healthyOrder.push(i);
    }
    quarantinedOrder.sort((a, b) => a.failUntil - b.failUntil);
    const order = healthyOrder.concat(quarantinedOrder.map(x => x.idx));
    const perAttemptTimeout = entry.mirrors.length > 1 ? 4500 : 7000;

    return (async () => {
      for (const idx of order) {
        const m = entry.mirrors[idx];
        const st = getMirrorStat(idx);
        const hdrs = {};
        if (m.ua) hdrs["User-Agent"] = m.ua;
        if (m.ref) hdrs["Referer"] = m.ref;
        try {
          const r = await fetchManifestOnce(m.url, hdrs, perAttemptTimeout);
          const trimmed = String(r.body || "").trimStart();
          if (r.status >= 200 && r.status < 300 && trimmed.startsWith("#EXTM3U") && (trimmed.includes("#EXTINF") || trimmed.includes("#EXT-X-STREAM-INF"))) {
            const failAtAttempt = idx !== order[0] || (stickyIdx >= 0 && idx !== stickyIdx);
            if (failAtAttempt) proxyStats.mirrorFailovers += 1;
            st.okCount += 1;
            st.failUntil = 0;
            st.lastMs = r.ms || 0;
            st.lastOkAt = Date.now();
            st.lastErr = "";
            chHealth.activeIdx = idx;
            chHealth.updatedAt = Date.now();
            chHealth.lastMs = r.ms || 0;

            const suffix =
              (m.ua ? `&ua=${encodeURIComponent(b64uEncode(m.ua))}` : "") +
              (m.ref ? `&ref=${encodeURIComponent(b64uEncode(m.ref))}` : "");
            const rewritten = rewriteHlsManifest(
              r.body,
              r.finalUrl || m.url,
              (abs) => `${reqOrigin}/api/live-proxy/m3u8?u=${encodeURIComponent(b64uEncode(abs))}${suffix}`,
              (abs) => `${reqOrigin}/api/live-proxy/seg?u=${encodeURIComponent(b64uEncode(abs))}${suffix}`
            );
            proxyStats.manifestsServed += 1;
            res.writeHead(200, {
              "Content-Type": "application/vnd.apple.mpegurl",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
              "X-Marianflix-Mirror": `${idx + 1}/${entry.mirrors.length}`,
              "X-Marianflix-Latency": `${r.ms || 0}ms`,
              "X-Marianflix-DNS": r.dnsSource || "system"
            });
            return res.end(rewritten);
          }
          st.failCount += 1;
          st.failUntil = Date.now() + MIRROR_QUARANTINE_MS;
          st.lastErr = `HTTP ${r.status || 0}`;
        } catch (err) {
          st.failCount += 1;
          st.failUntil = Date.now() + MIRROR_QUARANTINE_MS;
          st.lastErr = String((err && err.message) || "error").slice(0, 80);
        }
      }
      proxyStats.upstreamErrors += 1;
      res.writeHead(502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      res.end("All channel mirrors unavailable");
    })();
  }

  // API: Stateless Live HLS Proxy (fixes CORS, Mixed Content, custom User-Agent/Referer, non-standard ports & TLS certs)
  if (pathname === "/api/live-proxy/m3u8" || pathname === "/api/live-proxy/seg") {
    const rawU = b64uDecode(parsed.query.u || "");
    if (!isAllowedUpstreamUrl(rawU)) {
      res.writeHead(400, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      return res.end("Invalid or disallowed stream URL");
    }
    const ua = b64uDecode(parsed.query.ua || "");
    const ref = b64uDecode(parsed.query.ref || "");
    const customHeaders = {};
    if (ua) customHeaders["User-Agent"] = ua;
    if (ref) customHeaders["Referer"] = ref;
    const suffix =
      (ua ? `&ua=${encodeURIComponent(b64uEncode(ua))}` : "") +
      (ref ? `&ref=${encodeURIComponent(b64uEncode(ref))}` : "");

    if (pathname === "/api/live-proxy/seg") {
      proxyStats.segmentsServed += 1;
      return proxyRequest(rawU, customHeaders, req, res, null, { useDnsx: false });
    }

    return proxyRequest(
      rawU,
      customHeaders,
      req,
      res,
      (status, headers, rawManifest, finalUrl, rawBuf, dnsSource) => {
        if (status >= 400) {
          proxyStats.upstreamErrors += 1;
          res.writeHead(status === 404 ? 404 : 502, {
            "Content-Type": "text/plain",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
            "X-Marianflix-DNS": dnsSource || "system"
          });
          return res.end(`Upstream HTTP ${status}`);
        }
        const trimmed = String(rawManifest || "").trimStart();
        if (!trimmed.startsWith("#EXTM3U")) {
          proxyStats.segmentsServed += 1;
          res.writeHead(200, {
            "Content-Type": (headers && headers["content-type"]) || "application/octet-stream",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
            "X-Marianflix-DNS": dnsSource || "system"
          });
          return res.end(rawBuf || rawManifest);
        }
        const rewritten = rewriteHlsManifest(
          rawManifest,
          finalUrl || rawU,
          (abs) => `${reqOrigin}/api/live-proxy/m3u8?u=${encodeURIComponent(b64uEncode(abs))}${suffix}`,
          (abs) => `${reqOrigin}/api/live-proxy/seg?u=${encodeURIComponent(b64uEncode(abs))}${suffix}`
        );
        proxyStats.manifestsServed += 1;
        res.writeHead(200, {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          "X-Marianflix-DNS": dnsSource || "system"
        });
        res.end(rewritten);
      },
      { useDnsx: false }
    );
  }

  // API: Generic Proxy for Custom VOD M3U streams
  if (pathname === "/api/proxy") {
    const targetUrl = String(parsed.query.url || "").trim();
    if (!isAllowedUpstreamUrl(targetUrl)) {
      res.writeHead(400, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      return res.end("Invalid proxy url");
    }
    if (/\.m3u8(\?|$)/i.test(targetUrl)) {
      return proxyRequest(
        targetUrl,
        { "User-Agent": DEFAULT_LIVE_UA },
        req,
        res,
        (status, headers, rawManifest, finalUrl, rawBuf) => {
          if (status >= 400) {
            res.writeHead(status === 404 ? 404 : 502, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
            return res.end(`Upstream HTTP ${status}`);
          }
          const trimmed = String(rawManifest || "").trimStart();
          if (!trimmed.startsWith("#EXTM3U")) {
            res.writeHead(200, {
              "Content-Type": (headers && headers["content-type"]) || "application/octet-stream",
              "Access-Control-Allow-Origin": "*"
            });
            return res.end(rawBuf || rawManifest);
          }
          const rewritten = rewriteHlsManifest(
            rawManifest,
            finalUrl || targetUrl,
            (abs) => `${reqOrigin}/api/live-proxy/m3u8?u=${encodeURIComponent(b64uEncode(abs))}`,
            (abs) => `${reqOrigin}/api/live-proxy/seg?u=${encodeURIComponent(b64uEncode(abs))}`
          );
          res.writeHead(200, {
            "Content-Type": "application/vnd.apple.mpegurl",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
          });
          res.end(rewritten);
        },
        { useDnsx: false }
      );
    }
    return proxyRequest(targetUrl, { "User-Agent": DEFAULT_LIVE_UA }, req, res, null, { useDnsx: false });
  }

  // API: Proxy Subtitle SRT
  if (pathname === "/api/sub") {
    const subUrl = parsed.query.url || "";
    if (!subUrl) {
      res.writeHead(400);
      return res.end("Missing subtitle url");
    }
    return proxyRequest(
      subUrl,
      { "User-Agent": "Ranger/4.9.4-17294ac0" },
      req,
      res,
      (status, headers, rawText) => {
        res.writeHead(status, {
          "Content-Type": "text/plain; charset=utf-8",
          "Access-Control-Allow-Origin": "*"
        });
        res.end(rawText);
      }
    );
  }

  // API: Virtual VOD HLS for instant seeking (-10s/+10s/timeline) & independent Audio PID switching
  if (pathname.startsWith("/api/vod-hls/")) {
    const parts = pathname.slice("/api/vod-hls/".length).split("/");
    const token = parts[0];
    const subPath = parts.slice(1).join("/");
    const entry = streamTokens.get(token);
    if (!entry || !entry.totalLen) {
      res.writeHead(404);
      return res.end("VOD HLS token expired");
    }
    const audioIdx = parseInt(parsed.query.audio, 10) || 0;

    if (subPath === "index.m3u8") {
      const segDur = 8;
      const totalDur = Math.max(60, entry.durationSec || 5400);
      const segCount = Math.max(1, Math.ceil(totalDur / segDur));
      const totalPackets = Math.floor(entry.totalLen / 188);
      const pktsPerSeg = Math.max(100, Math.floor(totalPackets / segCount));
      const lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-TARGETDURATION:" + (segDur + 2),
        "#EXT-X-MEDIA-SEQUENCE:0"
      ];
      let pktCursor = 0;
      for (let i = 0; i < segCount && pktCursor < totalPackets; i++) {
        const nextPkt = (i === segCount - 1) ? totalPackets : Math.min(totalPackets, pktCursor + pktsPerSeg);
        const startByte = pktCursor * 188;
        const endByte = (nextPkt * 188) - 1;
        const dur = (i === segCount - 1)
          ? Math.max(1, totalDur - (i * segDur))
          : segDur;
        lines.push(`#EXTINF:${dur.toFixed(3)},`);
        lines.push(`/api/vod-hls/${token}/seg_${startByte}_${endByte}.ts?audio=${audioIdx}`);
        pktCursor = nextPkt;
      }
      lines.push("#EXT-X-ENDLIST");
      const m3u8 = lines.join("\n") + "\n";
      res.writeHead(200, {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      });
      return res.end(m3u8);
    }

    const m = /^seg_(\d+)_(\d+)\.ts$/.exec(subPath);
    if (m) {
      const startByte = parseInt(m[1], 10);
      const endByte = parseInt(m[2], 10);
      return fetchRangeBuffer(entry.url, entry.headers, startByte, endByte)
        .then(({ buf }) => {
          // Ensure PAT + PMT are at the start of every seek segment so hls.js decodes immediately on seek
          let outBuf = buf;
          if (startByte > 0 && entry.patPacket && entry.pmtPacket) {
            outBuf = Buffer.concat([entry.patPacket, entry.pmtPacket, buf]);
          }
          if (audioIdx > 0 && entry.audioPids && entry.audioPids.length > audioIdx) {
            swapTsPids(outBuf, entry.audioPids[0], entry.audioPids[audioIdx]);
          }
          res.writeHead(200, {
            "Content-Type": "video/mp2t",
            "Content-Length": outBuf.length,
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
          });
          res.end(outBuf);
        })
        .catch((err) => {
          if (!res.headersSent) {
            res.writeHead(502);
            res.end("Segment error: " + err.message);
          }
        });
    }
  }

  // API: Stream VOD (.ts / .mp4)
  if (pathname.startsWith("/api/stream/")) {
    const filePart = pathname.slice("/api/stream/".length);
    const token = filePart.split(".")[0];
    const entry = streamTokens.get(token);
    if (!entry) {
      res.writeHead(404);
      return res.end("Stream token expired");
    }
    return proxyRequest(entry.url, entry.headers, req, res, null);
  }

  // API: Stream Live HLS (.m3u8 and segments)
  if (pathname.startsWith("/api/hls/")) {
    const parts = pathname.slice("/api/hls/".length).split("/");
    const token = parts[0];
    const subPath = parts.slice(1).join("/");
    const entry = streamTokens.get(token);
    if (!entry) {
      res.writeHead(404);
      return res.end("HLS token expired");
    }
    entry.at = Date.now();
    streamTokens.delete(token);
    streamTokens.set(token, entry);

    if (subPath === "index.m3u8" || subPath.startsWith("child_")) {
      const targetUrl =
        subPath === "index.m3u8"
          ? entry.url
          : Buffer.from(subPath.slice("child_".length), "base64url").toString("utf8");

      return proxyRequest(targetUrl, entry.headers, req, res, (status, headers, rawManifest, finalUrl) => {
        if (status >= 400) {
          res.writeHead(status === 404 ? 404 : 502, {
            "Content-Type": "text/plain",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
          });
          return res.end(`Upstream HTTP ${status}`);
        }
        const rewritten = rewriteHlsManifest(
          rawManifest,
          finalUrl || targetUrl,
          (abs) => `${reqOrigin}/api/hls/${token}/child_${Buffer.from(abs, "utf8").toString("base64url")}`,
          (abs) => `${reqOrigin}/api/hls/${token}/seg_${Buffer.from(abs, "utf8").toString("base64url")}.ts`
        );

        res.writeHead(200, {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store"
        });
        res.end(rewritten);
      });
    }

    if (subPath.startsWith("seg_")) {
      const b64 = subPath.slice("seg_".length).replace(/\.ts$/i, "");
      const segUrl = Buffer.from(b64, "base64url").toString("utf8");
      return proxyRequest(segUrl, entry.headers, req, res, null);
    }
  }

  // Static files
  let staticFile = pathname === "/" ? "index.html" : pathname.slice(1);
  const fullPath = path.join(__dirname, staticFile);
  if (fullPath.startsWith(__dirname) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    const ext = path.extname(fullPath).toLowerCase();
    const mimeMap = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".m3u": "audio/x-mpegurl; charset=utf-8",
      ".m3u8": "application/vnd.apple.mpegurl; charset=utf-8",
      ".png": "image/png",
      ".svg": "image/svg+xml"
    };
    res.writeHead(200, {
      "Content-Type": mimeMap[ext] || "application/octet-stream",
      "Access-Control-Allow-Origin": "*"
    });
    return fs.createReadStream(fullPath).pipe(res);
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`====================================================`);
  console.log(`  MARIANFLIX WEB ACTIVO EN: http://localhost:${PORT}`);
  console.log(`====================================================`);
  // Auto-activate portal session on boot (uses direct v8/active on Render/US, or seeds/manual proxy)
  setTimeout(() => {
    try {
      magis.ensureSession((err, sess) => {
        if (err) console.log("[boot] sesión inicial pendiente:", err.message);
        else console.log("[boot] sesión VOD activada automáticamente (sn=" + String((sess && sess.sn) || "").slice(0, 12) + ")");
      });
    } catch (_) {}
  }, 500);

  // Render self-keepalive ping every 10 minutes when RENDER_EXTERNAL_URL is set
  const renderExtUrl = String(process.env.RENDER_EXTERNAL_URL || "").trim().replace(/\/+$/, "");
  if (renderExtUrl) {
    setInterval(() => {
      try {
        const mod = renderExtUrl.startsWith("https://") ? https : http;
        const r = mod.get(`${renderExtUrl}/health`, { timeout: 10000 }, (resp) => { resp.resume(); });
        r.on("error", () => {});
      } catch (_) {}
    }, 10 * 60 * 1000);
  }
});
