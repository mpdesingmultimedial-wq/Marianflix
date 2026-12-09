"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const crypto = require("crypto");

const WEB_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(WEB_DIR, "..");
const LIVE_JSON_PATH = path.join(WEB_DIR, "live_channels.json");
const ARG_M3U_PATH = path.join(WEB_DIR, "argentina.m3u");
const SA_M3U_PATH = path.join(WEB_DIR, "sudamerica.m3u");
const ALL_M3U_PATH = path.join(WEB_DIR, "playlist.m3u");
const ARG_STABLE_M3U_PATH = path.join(WEB_DIR, "argentina_estable.m3u");
const SA_STABLE_M3U_PATH = path.join(WEB_DIR, "sudamerica_estable.m3u");
const ALL_STABLE_M3U_PATH = path.join(WEB_DIR, "playlist_estable.m3u");
const RADIOS_M3U_PATH = path.join(WEB_DIR, "radios.m3u");
const SOURCES_JSON_PATH = path.join(WEB_DIR, "github_sources.json");
const MIRRORS_JSON_PATH = path.join(WEB_DIR, "channel_mirrors.json");
const VOD_JSON_PATH = path.join(WEB_DIR, "vod_catalog.json");
const ROKU_JSON_PATH = path.join(ROOT_DIR, "Marianflix_Roku", "source", "live_channels.json");
const APK_JSON_PATH = path.join(ROOT_DIR, "Marianflix_v2", "app", "src", "main", "assets", "live_channels.json");
const APK_SOURCE_JSON_PATH = path.join(ROOT_DIR, "Mariantv_plus", "app", "src", "main", "assets", "live_channels.json");

const DEFAULT_PROXY_BASE = process.env.MARIANFLIX_PROXY_BASE || "https://marianflix.onrender.com";
const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const EPG_AR = [
  "https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz",
  "https://open-epg.com/files/argentina.xml.gz"
].join(",");
const EPG_ALL = [
  EPG_AR,
  "https://epgshare01.online/epgshare01/epg_ripper_MX1.xml.gz",
  "https://epgshare01.online/epgshare01/epg_ripper_ES1.xml.gz"
].join(",");

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 128 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 128, rejectUnauthorized: false });

const OTHER_COUNTRIES_SET = new Set([
  "uruguay", "chile", "paraguay", "bolivia", "perú", "peru",
  "ecuador", "colombia", "venezuela", "sudamérica", "sudamerica"
]);

const GITHUB_SOURCES = {
  argentina: [
    { tag: "camammoli_ar", url: "https://raw.githubusercontent.com/camammoli/iptv/master/canales.m3u", country: "Argentina" },
    { tag: "iptv_ar", url: "https://iptv-org.github.io/iptv/countries/ar.m3u", country: "Argentina" },
    { tag: "streams_ar", url: "https://raw.githubusercontent.com/iptv-org/iptv/master/streams/ar.m3u", country: "Argentina" },
    { tag: "free_ar", url: "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlists/playlist_argentina.m3u8", country: "Argentina" }
  ],
  argentina_extra: [
    { tag: "nicor_arglo", url: "https://raw.githubusercontent.com/nicor1029/Argentina/refs/heads/main/arglo.m3u" }
  ],
  argentina_official_tv: [
    { tag: "annasophia_tv_official", url: "https://raw.githubusercontent.com/annasophiatejeiro-hue/TV/main/TV2.m3u8" }
  ],
  radios: [
    { tag: "annasophia_radios", url: "https://raw.githubusercontent.com/annasophiatejeiro-hue/TV/main/radio.m3u8" }
  ],
  fast: [
    { tag: "lg_ar", url: "https://www.apsattv.com/arlg.m3u", platform: "LG Channels AR", region: "AR" },
    { tag: "lg_mx", url: "https://www.apsattv.com/mxlg.m3u", platform: "LG Channels LATAM", region: "LATAM" },
    { tag: "lg_es", url: "https://www.apsattv.com/eslg.m3u", platform: "LG Channels ES", region: "ES" },
    { tag: "lg_co", url: "https://www.apsattv.com/colg.m3u", platform: "LG Channels CO", region: "CO" },
    { tag: "lg_cl", url: "https://www.apsattv.com/cllg.m3u", platform: "LG Channels CL", region: "CL" },
    { tag: "lg_pe", url: "https://www.apsattv.com/pelg.m3u", platform: "LG Channels PE", region: "PE" },
    { tag: "xumo", url: "https://www.apsattv.com/xumo.m3u", platform: "Xumo", region: "US" }
  ],
  modern_categories: [
    { tag: "iptv_movies", url: "https://iptv-org.github.io/iptv/categories/movies.m3u", forcedCategory: "Películas" },
    { tag: "iptv_series", url: "https://iptv-org.github.io/iptv/categories/series.m3u", forcedCategory: "Series" },
    { tag: "iptv_sports", url: "https://iptv-org.github.io/iptv/categories/sports.m3u", forcedCategory: "Deportes" },
    { tag: "iptv_kids", url: "https://iptv-org.github.io/iptv/categories/kids.m3u", forcedCategory: "Infantil" },
    { tag: "iptv_animation", url: "https://iptv-org.github.io/iptv/categories/animation.m3u", forcedCategory: "Infantil" },
    { tag: "iptv_doc", url: "https://iptv-org.github.io/iptv/categories/documentary.m3u", forcedCategory: "Documentales y Cultura" }
  ],
  latam_spa: [
    { tag: "open_atlas_spa", url: "https://raw.githubusercontent.com/IMAN-Py/open-tv-atlas/main/playlists/spa/all.m3u" },
    { tag: "iptv_latam", url: "https://iptv-org.github.io/iptv/regions/latam.m3u" },
    { tag: "tdt", url: "https://www.tdtchannels.com/lists/tv.m3u" }
  ]
};

function isOtherCountryCategory(cat) {
  return OTHER_COUNTRIES_SET.has(String(cat || "").trim().toLowerCase());
}

function isAudioStreamUrl(u) {
  const s = String(u || "").trim();
  if (!s || /\.m3u8(\?|$)/i.test(s)) return false;
  return /\.(mp3|aac|ogg)(\?|$)|livestream-redirect|\/stream(\?|$)|\/listen(\?|$)|icecast|sc_rad/i.test(s);
}

function hasNonLatinScript(title) {
  return /[\u0400-\u04FF\u0590-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(String(title || ""));
}

function isClassicOrRetroChannel(c) {
  if (!c) return false;
  const hay = `${c.title || ""} ${c.groupTitle || ""} ${c.description || ""}`;
  return /\b(cl[aá]sic[oa]s?|classic[s]?|retro|vintage|oldies|golden\s*age|nostalgia|tcm\b|volver\b|cine\s*mudo|western[s]?|del\s*oeste|grjngo|black\s*&\s*white|blanco\s*y\s*negro|silent\s*film|antigu[oa]s?|ayer)\b/i.test(hay);
}

function isForeignLocalLgChannel(title) {
  return /\b(canal\s*6\s*(cdmx|monterrey)|azteca\s*(uno|internacional|deportes)|milenio(\s+televisi[oó]n)?|imagen\s*tv(\s+plus)?|adn40|telediario\s*now|c4\s*en\s*alerta|newsmax2?|usa\s*today(\s+news)?|arirang|ytn|shark\s*tank\s*m[eé]xico|dark\s*matter\s*tv\s*mexico|fia|aym\s*sports|world\s*billiards|cbs\s*news|abc\s*news|nbc\s*news|fox\s*weather|accuweather|local\s*now|spectrum\s*news|today\s*all\s*day|reuters\s*60|sky\s*news|scripps\s*news|cbc\s*news|cheddar\s*news|salem\s*news|oan\s*plus|livenow\s*from\s*fox|cnn\s*headlines|tyt\b|telef[oó]rmula|la\s*1\b|la\s*2\b|tdp\b|masterchef\s*m[eé]xico|nolly\s*africa|bollywood)\b/i.test(String(title || ""));
}

function cleanImportedTitle(raw) {
  return String(raw || "")
    .replace(/[\u{1F1E6}-\u{1F1FF}]+/gu, "")
    .replace(/\((?:Op\.|Opci[oó]n)\s*\d+\)/gi, "")
    .replace(/\s*\[(?:Geo-blocked|Not 24\/7)[^\]]*\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isOfficialPublicArgTvItem(c) {
  if (!c || !c.streamUrl || isAudioStreamUrl(c.streamUrl)) return false;
  const u = c.streamUrl.trim();
  if (/nimblesessionid=|ote=/i.test(u)) return false;
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
  } catch (_) {
    return false;
  }
  if (/(trapemn\.tv|edge-apps\.net|alwaysdata\.net|workers\.dev|manotv|nxtv\.com\.br|moderntv\.eu|jmp2\.uk|radiosargentina\.com\.ar|embedplay|leiniao\.com)/i.test(u)) {
    return false;
  }
  const meta = `${c.groupTitle || ""} ${c.title || ""}`;
  if (isPlutoChannel(c)) return false;
  if (/\b(espn|fox\s*sports|tnt\s*sports|tyc\s*sports|dsports|directv|hbo|cinemax|warner|tnt\b|space|a&e|axn|sony|universal|star\s*channel|fx\b|history|discovery|natgeo|national\s*geo|disney|cartoon\s*network|nickelodeon|nick\b|mtv|paramount|amc|golden|cinecanal|studio\s*universal|syfy|tlc|animal\s*planet|volver|magazine|el\s*gourmet|mas\s*chic|film&arts|cnn\s*brasil|globonews|telemundo|univision)\b/i.test(meta)) {
    return false;
  }
  if (!/(vodgc\.net|dai\.google\.com|qaotic\.net|telecentro\.net\.ar|dps\.live|sersat\.com|streamlock\.net|coninfo\.net|sensa\.com\.ar|mdstrm\.com|streamcasthd\.com|gesell\.com\.ar|amg00803-cnnfast.*amagi\.tv)/i.test(u)) {
    return false;
  }
  return /🇦🇷|argentina|noticias|webcams|corrientes|c[oó]rdoba|gesell|las le[nñ]as|cnn en espa[nñ]ol/i.test(meta) && !/🇧🇷|🇨🇦|🇺🇸/.test(meta);
}

function normalizeOfficialArgTvCandidate(c) {
  const t = cleanImportedTitle(c.title);
  let title = t;
  if (/^(el\s*trece|eltrece)$/i.test(t)) title = "El Trece HD (Argentina)";
  else if (/^am[eé]rica\s*tv$/i.test(t)) title = "América TV HD (Argentina)";
  else if (/^(tn|todo\s*noticias)$/i.test(t)) title = "TN (Todo Noticias)";
  else if (/^net\s*tv$|^nettv$/i.test(t)) title = "Net TV HD (Argentina)";
  else if (/^canal\s*26$/i.test(t)) title = "Canal 26 Noticias HD (Argentina)";
  else if (/^telemax$/i.test(t)) title = "Telemax HD (Argentina)";
  else if (/^cnn\s*en\s*espa[nñ]ol$/i.test(t)) title = "CNN en Español";
  const isCnnFast = /^cnn\s*en\s*espa[nñ]ol$/i.test(t);
  return Object.assign({}, c, {
    title,
    country: isCnnFast ? "" : "Argentina",
    origCategory: isCnnFast ? "Noticias" : "Argentina",
    groupTitle: isCnnFast ? "Noticias" : (cleanImportedTitle(c.groupTitle) || "Argentina")
  });
}

function isOfficialPublicRadioItem(c) {
  if (!c || !c.streamUrl) return false;
  const u = c.streamUrl.trim();
  if (/nimblesessionid=/i.test(u)) return false;
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
  } catch (_) {
    return false;
  }
  if (!/(streamtheworld\.com|stweb\.tv|telecentro\.net\.ar|edge-access\.net|solumedia\.com\.ar|stream\.radio\.co|mediainbox\.net|digitar\.net)/i.test(u)) {
    return false;
  }
  const meta = `${c.groupTitle || ""} ${c.title || ""}`;
  if (/🇧🇷|🇧🇪|\b(bahia|o dia|tomorrowland|disney\s*91\.3)\b/i.test(meta)) return false;
  return /🇦🇷|\b(aspen|blue|cadena\s*3|cadena\s*heat|continental|delta|disney|dsports|la\s*100|ln\+|la\s*red|latina|los\s*40|mega|metro|m[ií]a|mia|mitre|nacional|one|pop|rivadavia|rock\s*&\s*pop|s[oó]nica|sonica|urbana|vale|vorterix)\b/i.test(meta);
}

function normalizeOfficialRadioCandidate(c) {
  const title = cleanImportedTitle(c.title);
  return Object.assign({}, c, {
    title,
    origCategory: "Radios Argentina",
    groupTitle: "Radios Argentina"
  });
}

function isPlutoChannel(c) {
  if (!c) return false;
  if (c.plutoId) return true;
  const cat = String(c.category || c.origCategory || "").toLowerCase();
  if (cat === "pluto tv" || cat === "plex tv" || cat === "samsung tv plus") return true;
  const hay = `${c.title || ""} ${c.category || ""} ${c.origCategory || ""} ${c.groupTitle || ""} ${c.streamUrl || ""}`;
  return /(pluto\.tv|jmp2\.uk\/plu-|\bpluto\s*tv\b|provider\.plex\.tv|\bplex\s*tv\b|jmp2\.uk\/stvp-|samsung\.wurl\.com|\bsamsung\s*tv\s*plus\b)/i.test(hay);
}

function isDisallowedStream(c) {
  if (!c || !c.streamUrl) return true;
  const u = c.streamUrl.trim();
  const title = String(c.title || "");
  if (/\.flv(\?|$)/i.test(u)) return true;
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (h === "localhost" || h === "::1" || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) {
      return true;
    }
  } catch (_) {
    return true;
  }
  if (/(simpson|tom\s*&\s*jerry|tom\s+and\s+jerry)/i.test(title) && /bozztv|vaughnsoft|ssh101/i.test(u)) {
    return true;
  }
  return false;
}

function cleanChannelTitle(rawTitle, platform) {
  let t = String(rawTitle || "")
    .replace(/\s*\[(?:Geo-blocked|Not 24\/7)[^\]]*\]/gi, "")
    .replace(/\s+\|\s+/g, " - ")
    .trim();
  if (platform && /^lg channels/i.test(platform)) {
    t = t.replace(/^\d{2,4}\s+/, "").trim();
  }
  return t;
}

function fetchRaw(targetUrl, opts = {}) {
  const timeoutMs = opts.timeoutMs || 6500;
  const maxBytes = opts.maxBytes || 24576;
  const redirectsLeft = opts.redirectsLeft !== undefined ? opts.redirectsLeft : 5;
  const headers = Object.assign(
    {
      "User-Agent": opts.userAgent || DEFAULT_UA,
      Accept: "*/*",
      "Accept-Encoding": "identity"
    },
    opts.referrer ? { Referer: opts.referrer } : {},
    opts.range ? { Range: opts.range } : {}
  );

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      return reject(e);
    }
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const t0 = Date.now();
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const req = mod.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: "GET",
        agent: isHttps ? httpsAgent : httpAgent,
        rejectUnauthorized: false,
        headers
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, targetUrl).href;
          } catch (_) {
            res.resume();
            return done(new Error("Invalid redirect"));
          }
          res.resume();
          return fetchRaw(nextUrl, Object.assign({}, opts, { redirectsLeft: redirectsLeft - 1 })).then(
            (v) => done(null, v),
            (e) => done(e)
          );
        }

        const chunks = [];
        let total = 0;
        let finished = false;
        const finishRes = () => {
          if (finished) return;
          finished = true;
          const buf = Buffer.concat(chunks);
          done(null, {
            url: targetUrl,
            status: res.statusCode || 0,
            headers: res.headers || {},
            latencyMs: Date.now() - t0,
            buf
          });
        };

        res.on("data", (c) => {
          chunks.push(c);
          total += c.length;
          if (total >= maxBytes) {
            finishRes();
            try { req.destroy(); } catch (_) {}
          }
        });
        res.on("end", finishRes);
        res.on("error", (e) => {
          if (total > 0) finishRes();
          else done(e);
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      try { req.destroy(new Error("Timeout")); } catch (_) {}
      done(new Error("Timeout"));
    });
    req.on("error", (e) => done(e));
    req.end();
  });
}

function isStreamableUrl(u) {
  if (!u || typeof u !== "string") return false;
  const s = u.trim();
  if (!/^https?:\/\//i.test(s)) return false;
  if (/(youtube\.com|youtu\.be|twitch\.tv|dailymotion\.com|vimeo\.com|facebook\.com|instagram\.com|tiktok\.com)/i.test(s)) return false;
  if (/\.html?(\?|$)/i.test(s)) return false;
  try {
    const p = new URL(s);
    if (!p.hostname) return false;
  } catch (_) {
    return false;
  }
  return true;
}

function isAdultText(category, title) {
  const txt = `${category || ""} ${title || ""}`.toLowerCase();
  if (txt.includes("adult swim") || txt.includes("venus media")) return false;
  return /\b(xxx|porno?|playboy|penthouse|hustler|brazzers|sextreme|dorcel|adulto|\+18|18\+)\b/.test(txt);
}

function parseExtinfAttr(line, attr) {
  const m = new RegExp(`${attr}=(?:"([^"]*)"|'([^']*)')`, "i").exec(line);
  return m ? (m[1] !== undefined ? m[1] : m[2]).trim() : "";
}

function parseM3uText(raw, sourceTag, extra = {}) {
  const lines = String(raw || "").split(/\r?\n/);
  const out = [];
  let cur = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF")) {
      const commaIdx = line.indexOf(",");
      const rawTitle = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : "";
      const title = cleanChannelTitle(rawTitle || parseExtinfAttr(line, "tvg-name"), extra.platform);
      cur = {
        tvgId: parseExtinfAttr(line, "tvg-id"),
        channelIdAttr: parseExtinfAttr(line, "channel-id"),
        title,
        logo: parseExtinfAttr(line, "tvg-logo"),
        groupTitle: parseExtinfAttr(line, "group-title"),
        userAgent: parseExtinfAttr(line, "http-user-agent"),
        referrer: parseExtinfAttr(line, "http-referrer"),
        sourceTag,
        country: extra.country || "",
        platform: extra.platform || "",
        region: extra.region || "",
        forcedCategory: extra.forcedCategory || ""
      };
    } else if (line.startsWith("#EXTVLCOPT:") && cur) {
      const opt = line.slice("#EXTVLCOPT:".length);
      if (/^http-user-agent=/i.test(opt)) {
        cur.userAgent = opt.slice("http-user-agent=".length).trim();
      } else if (/^http-referrer=/i.test(opt)) {
        cur.referrer = opt.slice("http-referrer=".length).trim();
      }
    } else if (!line.startsWith("#")) {
      if (cur && cur.title && isStreamableUrl(line)) {
        cur.streamUrl = line;
        if (!isPlutoChannel(cur) && !isDisallowedStream(cur) && !isClassicOrRetroChannel(cur) && !hasNonLatinScript(cur.title)) out.push(cur);
      }
      cur = null;
    }
  }
  return out;
}

function inferSouthAmericanCountry(c) {
  if (!c || c.platform) return "";
  if (String(c.country || "").toLowerCase() === "argentina") return "Argentina";
  if (String(c.origCategory || "").trim().toLowerCase() === "argentina") return "Argentina";
  const tid = String(c.tvgId || "").toLowerCase();
  if (/\.ar(@|$)/.test(tid)) return "Argentina";
  const g = String(c.groupTitle || "").toLowerCase();
  if (g.includes("argentina")) return "Argentina";
  const t = String(c.title || "").toLowerCase();
  if (/\((argentina|arg)\)/i.test(t) || /\b(el trece|eltrece|telefe|am[eé]rica tv|el nueve|tv p[uú]blica|net tv|bravo tv|telemax|canal 26|todo noticias|c5n|a24|cr[oó]nica|ln\+|deportv|tyc sports|argentin[ií]sima|paka\s?paka|encuentro|tec\s?tv|cine\.?ar|aire de santa fe|bariloche|mar del plata|pinamar|la pampa|ushuaia|misiones|neuqu[eé]n|tucum[aá]n|mendoza|c[oó]rdoba|rosario|locomotion|magic kids|retro m[aá]gico|13max|5tv|caras tv|camtv.*(gesell|le[nñ]as))\b/i.test(t)) {
    return "Argentina";
  }
  return "";
}

function classifyThematicCategory(c) {
  const t = String(c.title || "").toLowerCase();
  const g = String(c.groupTitle || c.origCategory || "").toLowerCase();
  const txt = `${t} ${g}`;
  if (isAdultText(g, t)) return "Adultos";
  if (c.forcedCategory) return c.forcedCategory;
  if (/\b(sport|deport|espn|tyc|fox sport|tnt sport|dsports|gol|dazn|fifa|nba|nfl|ufc|box|motor|f[uú]tbol|futbol|red bull|kickboxing|billiards|barca|motorvision|outdoor america)\b/.test(txt)) return "Deportes";
  if (/\b(kid|infantil|cartoon|disney|nick|nickelodeon|icarly|daria|paka|plim|baby|clan|boing|anim|toons|anime|animakids|energeek|toon goggles|pitufo|robocar|cocobi|reino infantil|winx)\b/.test(txt)) return "Infantil";
  if (/\b(news|notic|cnn|bbc|dw\b|france\s?24|euronews|rt\b|24h|ntn24|milenio|foro|telediario|c5n|a24|tn\b|ln\+|canal 26|cr[oó]nica|bloomberg)\b/.test(txt)) return "Noticias";
  if (/\b(series|novelas|drama|k-drama|romcom|blacklist|heirs|buen doctor|amor bajo|amor secreto|descendientes|friendly rivalry|belleza de gangnam|where stars|cuando los angeles|piel salvaje|peso del amor|coraz[oó]n|dramon|kanal d|rakuten viki|sony one\s*-\s*(series|[eé]xitos)|ion\b|ion mystery|dateline|cops|jail|cheaters|secretos|unreal|dangertv|escape perfecto|hell'?s kitchen|encantador de perros|empe[nñ]os|mtv reality|mtv con mi ex|ridiculousness|mr\.?\s?bean|failarmy|bromas|todo crimen|cr[ií]menes verdaderos|true crime|mystery|sitcom|telenovela)\b/.test(txt)) {
    return "Series";
  }
  if (/stream\.ads\.ottera\.tv/i.test(c.streamUrl || "") || (/\b(movie|movies|moviesphere|cine|cinema|film|filmelier|pel[ií]cula|pelis|runtime|freetv|free tv|cinepolis|canela|xumo|popcorn|adrenalina|cin[ee]spanto|sony one\s*(cinema|-\s*hits)|hallmark|gravitas|cinelife|hi-yah|spark tv|four fangs|dark matter|cindie|verdi|cine friki|rakuten tv|hbo|cinemax|warner|tnt\b|space|amc|axn|star|universal|paramount|sci-fi|terror|horror|acci[oó]n|accion|comedia|suspenso|thriller|rom[aá]ntic|ent channel|ent family|lg 1:\s*(film|spotlight))\b/.test(txt) && !/\bbanda\b/.test(txt))) {
    return "Películas";
  }
  if (/\b(music|m[uú]sica|mtv|htv|vh1|radio|fm\b|hits|rock|pop|cumbia|folclore|concert|sol\s*m[uú]sica|stingray|qwest|kbs world|smtown|yg tv|kpop|banda)\b/.test(txt)) return "Música";
  if (/\b(documentary|doc|cultur|scien|ciencia|hist|discovery|nat\s?geo|animal|gourmet|travel|viaje|journy|tastemade|planet|wildearth|weatherspy|kfood|k-asmr|pet collective|time\b|edu|universidad|relig|daystar|arte)\b/.test(txt)) return "Documentales y Cultura";
  if (/\b(tv abierta|general|abierta|nacional|tv p[uú]blica|telefe|el trece|el nueve|am[eé]rica|antena 3|cuatro|telecinco|las estrellas|caracol|rcn|tvn|mega)\b/.test(txt)) return "TV Abierta";
  if (c.origCategory && !isOtherCountryCategory(c.origCategory) && !/^(lg channels|xumo|cine y series|cultura y ciencia|tv|general)/i.test(c.origCategory)) {
    return c.origCategory;
  }
  return "Entretenimiento";
}

function mapGeneralCategory(c) {
  if (String(c.origCategory || "").toLowerCase() === "radios argentina" || String(c.category || "").toLowerCase() === "radios argentina") {
    return "Radios Argentina";
  }
  if (inferSouthAmericanCountry(c) === "Argentina") return "Argentina";
  return classifyThematicCategory(c);
}

function classifyArgSub(c) {
  const t = String(c.title || "").toLowerCase();
  const g = String(c.groupTitle || "").toLowerCase();
  const txt = `${t} ${g}`;
  if (/deport|sport|espn|tyc|fox sport|tnt sport|dsports|directv sport|futbol|fútbol|deportv|garag|motor|fifa/.test(txt)) return "Argentina - Deportes";
  if (/notic|news|todo noticias|\btn\b|c5n|a24|canal 26|cr[oó]nica|ln\+|la naci[oó]n|ip noticias|cnn|infobae|\+perfil|perfil/.test(txt)) return "Argentina - Noticias";
  if (/infantil|kids|disney|cartoon|nick|paka\s?paka|discovery kids|boomerang|toons|anime|plim plim|reino infantil|magic kids|locomotion|retro m[aá]gico/.test(txt)) return "Argentina - Infantil";
  if (/cine|movie|film|hbo|tnt\b|space\b|axn|warner|universal|star channel|sony|amc|volver|cine\.ar|cinear|serie|xtrema\s*(acci|cine|terror)/.test(txt)) return "Argentina - Cine y Series";
  if (/document|cultur|ciencia|discovery|nat\s?geo|history|encuentro|animal planet|tec\s?tv|el gourmet|aunar|universidad|orbe 21|relig/.test(txt)) return "Argentina - Documentales";
  if (/m[uú]sic|radio|mtv|htv|quiero|cm el canal|fm\s?\d|am\s?\d|vorterix|mitre|radio 10|aspen|la 100|urbana|beats|cumbia|folclor|chamam/.test(txt)) return "Argentina - Musica y Radio";
  if (/\bel trece\b|\beltrece\b|\btelefe\b|\bam[eé]rica\s*tv\b|^am[eé]rica\b|\bel nueve\b|\bcanal 9\b(?!9)|\btv p[uú]blica\b|\btelevisi[oó]n p[uú]blica\b|\bnet tv\b|\bbravo tv\b|\bciudad\b|\bmagazine\b|\btelemax\b/.test(t)) return "Argentina - Aire y Nacional";
  return "Argentina - Regional";
}

function argPriority(c) {
  const t = String(c.title || "").toLowerCase().trim();
  const rules = [
    /\b(el\s*trece|eltrece)\b/,
    /\btelefe\b/,
    /\bam[eé]rica\s*tv\b|^am[eé]rica(\s*\(|\s+hd|\s*$)/,
    /\b(el\s*nueve|canal\s*9)\b(?!9)/,
    /\b(tv\s*p[uú]blica|tv\s*publica|televisi[oó]n\s*p[uú]blica|television\s*publica)\b/,
    /\bnet\s*tv\b/,
    /\bbravo\s*tv\b/,
    /^tn(\s|$|\()|\btodo\s*noticias\b/,
    /\bc5n\b/,
    /\ba24\b/,
    /\bcanal\s*26\b/,
    /\bcr[oó]nica\b|\bcronica\b/,
    /\bln\+\b|\bla\s*naci[oó]n\b|\bla\s*nacion\b/,
    /\+perfil|\bip\s*noticias\b/,
    /\bdeportv\b/,
    /\btyc\s*sports\b/,
    /\btnt\s*sports\b/,
    /\bespn\b/,
    /\bfox\s*sports\b/,
    /\bdsports\b|\bdirectv\s*sports\b/,
    /\bfifa\+/,
    /\bcine\.?ar\b/,
    /\bencuentro\b/,
    /\bpaka\s?paka\b/
  ];
  for (let i = 0; i < rules.length; i++) {
    if (rules[i].test(t)) return i;
  }
  return 100;
}

function saChannelPriority(c) {
  const t = String(c.title || "").toLowerCase();
  if (/\b(canal\s*10|teledoce|monte\s*carlo|canal\s*4|tv\s*ciudad|tvn|mega|chilevisi[oó]n|canal\s*13|caracol|rcn|señal\s*colombia|senal\s*colombia|tv\s*per[uú]|panamericana|latina|atv|ecuavisa|teleamazonas|tc\s*televisi[oó]n|snt|telefuturo|trece|bolivia\s*tv|unitel|red\s*uno|venevision|televen|vtv|telesur)\b/i.test(t)) {
    return 10;
  }
  if (/\b(notic|news|24\s*horas|t13|cnn|ntn24|canal\s*n|rpp|deport|sport|gol|tnt|espn)\b/i.test(t)) return 20;
  return 50;
}

function isHttpsDomainUrl(u) {
  try {
    const p = new URL(u);
    if (p.protocol !== "https:") return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(p.hostname)) return false;
    return true;
  } catch (_) {
    return false;
  }
}

function parseMasterFirstVariant(m3uText, baseUrl) {
  const lines = m3uText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let maxHeight = 0;
  let firstVariant = "";
  let firstSegment = "";
  let afterStreamInf = false;
  let afterExtInf = false;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      const m = /RESOLUTION=\d+x(\d+)/i.exec(line);
      if (m) maxHeight = Math.max(maxHeight, parseInt(m[1], 10));
      afterStreamInf = true;
      afterExtInf = false;
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      afterExtInf = true;
      afterStreamInf = false;
      continue;
    }
    if (line.startsWith("#")) continue;
    try {
      const abs = new URL(line, baseUrl).href;
      if (afterStreamInf && !firstVariant) firstVariant = abs;
      if (afterExtInf && !firstSegment) firstSegment = abs;
    } catch (_) {}
    afterStreamInf = false;
    afterExtInf = false;
  }
  return { maxHeight, firstVariant, firstSegment };
}

function ratingFromHeight(h, fallback) {
  if (h >= 2160) return "4K";
  if (h >= 1080) return "FHD";
  if (h >= 720) return "HD";
  if (h > 0) return "SD";
  return fallback || "HD";
}

function computeNeedsProxy(streamUrl, hasCors, userAgent, referrer, platform) {
  if (platform || userAgent || referrer) return true;
  if (/^http:\/\//i.test(streamUrl)) return true;
  if (!hasCors) return true;
  try {
    const p = new URL(streamUrl);
    if (p.port && p.port !== "443" && p.port !== "80") return true;
  } catch (_) {}
  return false;
}

async function verifyCandidate(cand, depthMode) {
  if (isAudioStreamUrl(cand.streamUrl)) {
    try {
      const res = await fetchRaw(cand.streamUrl, {
        timeoutMs: 5000,
        maxBytes: 2048,
        userAgent: cand.userAgent || DEFAULT_UA,
        referrer: cand.referrer || ""
      });
      if (res.status < 200 || res.status >= 300 || res.buf.length < 64) return null;
      const ct = String(res.headers["content-type"] || "").toLowerCase();
      const headTxt = res.buf.toString("utf8", 0, Math.min(256, res.buf.length)).trimStart();
      if (/^<!doctype|^<html/i.test(headTxt)) return null;
      if (ct && !/(audio|ogg|octet-stream|mpeg|aac|icy)/i.test(ct) && !isAudioStreamUrl(cand.streamUrl)) return null;
      const acao = String(res.headers["access-control-allow-origin"] || "").trim();
      return {
        ok: true,
        latencyMs: res.latencyMs,
        hasCors: acao === "*" || acao.length > 0,
        rating: "AUDIO",
        needsProxy: /^http:\/\//i.test(cand.streamUrl)
      };
    } catch (_) {
      return null;
    }
  }

  const opts = {
    timeoutMs: depthMode === "deep" ? 6500 : depthMode === "variant" ? 5500 : 4500,
    maxBytes: 24576,
    userAgent: cand.userAgent || DEFAULT_UA,
    referrer: cand.referrer || ""
  };
  try {
    const res = await fetchRaw(cand.streamUrl, opts);
    if (res.status < 200 || res.status >= 300) return null;
    const ct = String(res.headers["content-type"] || "").toLowerCase();
    const acao = String(res.headers["access-control-allow-origin"] || "").trim();
    const hasCors = acao === "*" || acao.length > 0;
    const text = res.buf.toString("utf8");
    const trimmed = text.trimStart();

    if (/^<!doctype|^<html/i.test(trimmed)) return null;

    const looksHls = trimmed.startsWith("#EXTM3U") || /\.m3u8(\?|$)/i.test(cand.streamUrl) || ct.includes("mpegurl");
    if (looksHls) {
      if (!trimmed.startsWith("#EXTM3U")) return null;
      if (!trimmed.includes("#EXTINF") && !trimmed.includes("#EXT-X-STREAM-INF")) return null;

      const parsed = parseMasterFirstVariant(text, res.url);
      let maxHeight = parsed.maxHeight;
      let segUrl = parsed.firstSegment;

      if (trimmed.includes("#EXT-X-STREAM-INF") && parsed.firstVariant && (depthMode === "deep" || depthMode === "variant")) {
        const vRes = await fetchRaw(parsed.firstVariant, opts);
        if (vRes.status < 200 || vRes.status >= 300) return null;
        const vTxt = vRes.buf.toString("utf8").trimStart();
        if (!vTxt.startsWith("#EXTM3U") || !vTxt.includes("#EXTINF")) return null;
        const vParsed = parseMasterFirstVariant(vTxt, vRes.url);
        segUrl = vParsed.firstSegment;
      }

      if (depthMode === "deep" && segUrl) {
        try {
          const sRes = await fetchRaw(segUrl, Object.assign({}, opts, { maxBytes: 1024, range: "bytes=0-1023", timeoutMs: 5000 }));
          if (sRes.status < 200 || sRes.status >= 300 || sRes.buf.length === 0) return null;
          const sCt = String(sRes.headers["content-type"] || "").toLowerCase();
          if (sCt.includes("text/html")) return null;
        } catch (_) {
          return null;
        }
      }

      return {
        ok: true,
        latencyMs: res.latencyMs,
        hasCors,
        rating: ratingFromHeight(maxHeight, cand.rating),
        needsProxy: computeNeedsProxy(cand.streamUrl, hasCors, cand.userAgent, cand.referrer, cand.platform)
      };
    }

    if (ct.includes("video/") || ct.includes("application/octet-stream") || /\.(mp4|ts)(\?|$)/i.test(cand.streamUrl)) {
      if (res.buf.length < 128) return null;
      return {
        ok: true,
        latencyMs: res.latencyMs,
        hasCors,
        rating: cand.rating || "HD",
        needsProxy: computeNeedsProxy(cand.streamUrl, hasCors, cand.userAgent, cand.referrer, cand.platform)
      };
    }

    return null;
  } catch (_) {
    return null;
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(concurrency, Math.max(1, items.length)); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

async function fetchTextSource(u) {
  try {
    const r = await fetchRaw(u, { timeoutMs: 20000, maxBytes: 12 * 1024 * 1024 });
    if (r.status >= 200 && r.status < 300) return r.buf.toString("utf8");
  } catch (e) {
    console.warn("[warn] failed source:", u, e.message);
  }
  return "";
}

function cleanAttr(s) {
  return String(s || "").replace(/["\r\n]/g, " ").trim();
}

function b64uEncode(s) {
  return Buffer.from(String(s || ""), "utf8").toString("base64url");
}

function shouldSmartProxy(ch) {
  if (!ch || !ch.streamUrl) return false;
  if (ch.needsProxy || ch.userAgent || ch.referrer) return true;
  if (/^http:\/\//i.test(ch.streamUrl)) return true;
  try {
    const p = new URL(ch.streamUrl);
    if (p.port && p.port !== "443" && p.port !== "80") return true;
  } catch (_) {}
  return false;
}

function stableBaseTvgId(ch) {
  const raw = cleanAttr(ch.tvgId || "");
  if (raw && !/^tv_\d+$/i.test(raw) && !/^ch_\d+$/i.test(raw)) {
    return raw;
  }
  const normTitle = String(ch.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let host = "";
  try { host = new URL(ch.streamUrl).hostname.toLowerCase(); } catch (_) {}
  const hash = crypto.createHash("sha1").update(`${normTitle}|${host}|${ch.category || ""}`).digest("hex").slice(0, 10);
  return `mf_${hash}`;
}

function assignUniqueTvgIds(channels) {
  const seen = new Set();
  return channels.map((ch) => {
    const base = stableBaseTvgId(ch);
    let candidate = base;
    let n = 2;
    while (seen.has(candidate.toLowerCase())) {
      candidate = `${base}_b${n++}`;
    }
    seen.add(candidate.toLowerCase());
    return Object.assign({}, ch, { tvgId: candidate });
  });
}

const GROUP_SORT_ORDER = [
  "Argentina - Aire y Nacional",
  "Argentina - Noticias",
  "Argentina - Deportes",
  "Argentina - Cine y Series",
  "Argentina - Infantil",
  "Argentina - Documentales",
  "Argentina - Musica y Radio",
  "Argentina - Regional",
  "Radios Argentina",
  "Películas",
  "Series",
  "Deportes",
  "Infantil",
  "Noticias",
  "Documentales y Cultura",
  "Entretenimiento",
  "Música",
  "TV Abierta"
];
const GROUP_ORDER_MAP = new Map(GROUP_SORT_ORDER.map((g, i) => [g.toLowerCase(), i]));

function groupForChannel(ch, mode) {
  if (ch.category === "Radios Argentina") return "Radios Argentina";
  if (mode === "argentina" || ch.category === "Argentina") {
    return ch._argSub || classifyArgSub({ title: ch.title, groupTitle: ch.category });
  }
  return cleanAttr(ch.category || "Entretenimiento");
}

function sortChannelsForM3u(channels, mode) {
  return channels
    .map((ch, idx) => ({ ch, idx, grp: groupForChannel(ch, mode) }))
    .sort((a, b) => {
      const ga = GROUP_ORDER_MAP.has(a.grp.toLowerCase()) ? GROUP_ORDER_MAP.get(a.grp.toLowerCase()) : 999;
      const gb = GROUP_ORDER_MAP.has(b.grp.toLowerCase()) ? GROUP_ORDER_MAP.get(b.grp.toLowerCase()) : 999;
      if (ga !== gb) return ga - gb;
      if (ga === 999 && a.grp !== b.grp) return a.grp.localeCompare(b.grp);
      return a.idx - b.idx;
    })
    .map((x) => Object.assign({}, x.ch, { _resolvedGroup: x.grp }));
}

function epgHeaderForMode(mode) {
  if (mode === "radios") return "";
  if (mode === "argentina") return EPG_AR;
  return EPG_ALL;
}

function buildChannelMirrors(channels) {
  const normMirrorName = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
      .replace(/\b(hd|fhd|sd|uhd|4k|1080p|720p|480p|360p|576p|argentina)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const slugify = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");

  const grouped = new Map();
  for (const ch of channels) {
    if (!ch || !ch.streamUrl || /\.(mp4|mkv|webm)(\?|$)/i.test(ch.streamUrl) || isAudioStreamUrl(ch.streamUrl)) continue;
    const baseName = normMirrorName(ch.title);
    if (!baseName) continue;
    const key = slugify(`${ch.category}_${baseName}`);
    if (!key) continue;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(ch);
  }

  const mirrorsMap = {};
  const primaryKeyById = new Map();
  for (const [key, list] of grouped.entries()) {
    const hosts = new Set();
    const seenUrls = new Set();
    const uniqueMirrors = [];
    const sortedList = list.slice().sort((a, b) => {
      const ha = isHttpsDomainUrl(a.streamUrl) ? 0 : 1;
      const hb = isHttpsDomainUrl(b.streamUrl) ? 0 : 1;
      return ha - hb;
    });
    for (const item of sortedList) {
      const u = item.streamUrl.trim();
      if (seenUrls.has(u)) continue;
      seenUrls.add(u);
      try { hosts.add(new URL(u).host.toLowerCase()); } catch (_) { hosts.add(u); }
      const mEntry = { url: u };
      if (item.userAgent) mEntry.ua = item.userAgent;
      if (item.referrer) mEntry.ref = item.referrer;
      uniqueMirrors.push(mEntry);
    }
    if (hosts.size >= 2 && uniqueMirrors.length >= 2) {
      mirrorsMap[key] = {
        title: list[0].title,
        category: list[0].category,
        mirrors: uniqueMirrors
      };
      primaryKeyById.set(list[0].id, key);
    }
  }
  return { mirrorsMap, primaryKeyById };
}

function loadVodCatalogForM3u() {
  try {
    if (!fs.existsSync(VOD_JSON_PATH)) return [];
    const arr = JSON.parse(fs.readFileSync(VOD_JSON_PATH, "utf8"));
    return Array.isArray(arr) ? arr.filter((v) => v && v.title && v.streamUrl) : [];
  } catch (_) {
    return [];
  }
}

function appendVodLinesToM3u(lines, existingIdsSet) {
  const vodList = loadVodCatalogForM3u();
  let added = 0;
  for (const v of vodList) {
    const baseId = cleanAttr(v.tvgId || v.id || `vod_${added + 1}`);
    let tid = baseId;
    let n = 2;
    while (existingIdsSet.has(tid.toLowerCase())) tid = `${baseId}_${n++}`;
    existingIdsSet.add(tid.toLowerCase());
    const name = cleanAttr(v.title).replace(/,/g, " ");
    const logo = cleanAttr(v.posterUrl || "");
    const grp = cleanAttr(v.group || (v.kind === "series" ? "Series - Clásicos" : "Películas - Clásicos"));
    lines.push(`#EXTINF:-1 tvg-id="${tid}" tvg-name="${name}" tvg-logo="${logo}" group-title="${grp}",${name}`);
    lines.push(v.streamUrl);
    added++;
  }
  return added;
}

function buildM3u(channels, mode, includeVod = false) {
  const ordered = sortChannelsForM3u(channels, mode);
  const epg = epgHeaderForMode(mode);
  const lines = [epg ? `#EXTM3U x-tvg-url="${epg}"` : "#EXTM3U"];
  const usedIds = new Set();
  for (const ch of ordered) {
    if (isPlutoChannel(ch) || isDisallowedStream(ch) || isClassicOrRetroChannel(ch) || hasNonLatinScript(ch.title) || isAdultText(ch.category, ch.title)) continue;
    const name = cleanAttr(ch.title).replace(/,/g, " ");
    const logo = cleanAttr(ch.posterUrl);
    const group = ch._resolvedGroup || groupForChannel(ch, mode);
    const id = cleanAttr(ch.tvgId || ch.id);
    usedIds.add(id.toLowerCase());
    let attr = `#EXTINF:-1 tvg-id="${id}" tvg-name="${name}" tvg-logo="${logo}" group-title="${group}"`;
    if (ch.userAgent) attr += ` http-user-agent="${cleanAttr(ch.userAgent)}"`;
    if (ch.referrer) attr += ` http-referrer="${cleanAttr(ch.referrer)}"`;
    lines.push(`${attr},${name}`);
    if (ch.userAgent) lines.push(`#EXTVLCOPT:http-user-agent=${ch.userAgent}`);
    if (ch.referrer) lines.push(`#EXTVLCOPT:http-referrer=${ch.referrer}`);
    lines.push(ch.streamUrl);
  }
  if (includeVod) appendVodLinesToM3u(lines, usedIds);
  return lines.join("\n") + "\n";
}

function buildStableM3u(channels, mode, proxyBase = DEFAULT_PROXY_BASE, primaryKeyById = null, includeVod = false) {
  const base = String(proxyBase || DEFAULT_PROXY_BASE).replace(/\/+$/, "");
  const ordered = sortChannelsForM3u(channels, mode);
  const epg = epgHeaderForMode(mode);
  const lines = [epg ? `#EXTM3U x-tvg-url="${epg}"` : "#EXTM3U"];
  const usedIds = new Set();
  for (const ch of ordered) {
    if (isPlutoChannel(ch) || isDisallowedStream(ch) || isClassicOrRetroChannel(ch) || hasNonLatinScript(ch.title) || isAdultText(ch.category, ch.title)) continue;
    const name = cleanAttr(ch.title).replace(/,/g, " ");
    const logo = cleanAttr(ch.posterUrl);
    const group = ch._resolvedGroup || groupForChannel(ch, mode);
    const id = cleanAttr(ch.tvgId || ch.id);
    usedIds.add(id.toLowerCase());
    lines.push(`#EXTINF:-1 tvg-id="${id}" tvg-name="${name}" tvg-logo="${logo}" group-title="${group}",${name}`);
    if (isAudioStreamUrl(ch.streamUrl)) {
      if (/^http:\/\//i.test(ch.streamUrl)) {
        lines.push(`${base}/api/live-proxy/seg?u=${encodeURIComponent(b64uEncode(ch.streamUrl))}`);
      } else {
        lines.push(ch.streamUrl);
      }
    } else if (primaryKeyById && primaryKeyById.has(ch.id)) {
      lines.push(`${base}/api/ch/${encodeURIComponent(primaryKeyById.get(ch.id))}/index.m3u8`);
    } else if (shouldSmartProxy(ch)) {
      let pUrl = `${base}/api/live-proxy/m3u8?u=${encodeURIComponent(b64uEncode(ch.streamUrl))}`;
      if (ch.userAgent) pUrl += `&ua=${encodeURIComponent(b64uEncode(ch.userAgent))}`;
      if (ch.referrer) pUrl += `&ref=${encodeURIComponent(b64uEncode(ch.referrer))}`;
      lines.push(pUrl);
    } else {
      lines.push(ch.streamUrl);
    }
  }
  if (includeVod) appendVodLinesToM3u(lines, usedIds);
  return lines.join("\n") + "\n";
}

function normalizeChannelPoolCategory(chPool) {
  const seenThematic = new Set();
  const out = [];
  for (const ch of chPool) {
    if (!ch || !ch.streamUrl || isPlutoChannel(ch) || isDisallowedStream(ch)) continue;
    if (isOtherCountryCategory(ch.category) || isForeignLocalLgChannel(ch.title) || isClassicOrRetroChannel(ch) || hasNonLatinScript(ch.title)) continue;
    const copy = Object.assign({}, ch);
    delete copy.plutoId;
    const catLow = String(copy.category || "").toLowerCase();
    if (/^(lg channels|xumo|cine y series|cultura y ciencia)/i.test(catLow)) {
      copy.category = classifyThematicCategory({ title: copy.title, origCategory: copy.category, streamUrl: copy.streamUrl });
      const normKey = `${copy.category}|${String(copy.title || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      if (seenThematic.has(normKey)) continue;
      seenThematic.add(normKey);
    }
    if (copy.category === "Argentina") {
      copy._argSub = classifyArgSub({ title: copy.title, groupTitle: copy.category });
    }
    out.push(copy);
  }
  return out;
}

function writeAllOutputs(finalList, sourceStats) {
  const cleanPre = normalizeChannelPoolCategory(finalList);
  const withIds = assignUniqueTvgIds(cleanPre);
  const { mirrorsMap, primaryKeyById } = buildChannelMirrors(withIds);

  const cleanJsonList = withIds.map(({ _argSub, _resolvedGroup, ...rest }, idx) =>
    Object.assign({}, rest, { channelNumber: 101 + idx })
  );

  const argFinal = withIds.filter((ch) => ch.category === "Argentina" || ch.category === "Radios Argentina");
  const radiosFinal = withIds.filter((ch) => ch.category === "Radios Argentina");

  const jsonOut = JSON.stringify(cleanJsonList, null, 2);
  fs.writeFileSync(LIVE_JSON_PATH, jsonOut, "utf8");
  fs.writeFileSync(MIRRORS_JSON_PATH, JSON.stringify(mirrorsMap, null, 2), "utf8");
  fs.writeFileSync(ARG_M3U_PATH, buildM3u(argFinal, "argentina", false), "utf8");
  fs.writeFileSync(ALL_M3U_PATH, buildM3u(withIds, "all", false), "utf8");

  fs.writeFileSync(ARG_STABLE_M3U_PATH, buildStableM3u(argFinal, "argentina", DEFAULT_PROXY_BASE, primaryKeyById, false), "utf8");
  fs.writeFileSync(ALL_STABLE_M3U_PATH, buildStableM3u(withIds, "all", DEFAULT_PROXY_BASE, primaryKeyById, false), "utf8");
  fs.writeFileSync(RADIOS_M3U_PATH, buildStableM3u(radiosFinal, "radios", DEFAULT_PROXY_BASE, null, false), "utf8");

  for (const legacyFile of [SA_M3U_PATH, SA_STABLE_M3U_PATH]) {
    try {
      if (fs.existsSync(legacyFile)) fs.unlinkSync(legacyFile);
    } catch (_) {}
  }

  if (fs.existsSync(path.dirname(ROKU_JSON_PATH))) {
    fs.writeFileSync(ROKU_JSON_PATH, jsonOut, "utf8");
  }
  if (fs.existsSync(path.dirname(APK_JSON_PATH))) {
    fs.writeFileSync(APK_JSON_PATH, jsonOut, "utf8");
  }

  const catSummary = {};
  for (const ch of cleanJsonList) {
    catSummary[ch.category] = (catSummary[ch.category] || 0) + 1;
  }

  const summaryPayload = {
    updatedAt: new Date().toISOString(),
    totalVerified: cleanJsonList.length,
    argentinaVerified: argFinal.length,
    radiosVerified: radiosFinal.length,
    mirrorGroups: Object.keys(mirrorsMap).length,
    vodCount: 0,
    categoryBreakdown: catSummary,
    sources: sourceStats
  };
  fs.writeFileSync(SOURCES_JSON_PATH, JSON.stringify(summaryPayload, null, 2), "utf8");

  console.log("[DONE]");
  console.log(`Total verified channels: ${cleanJsonList.length}`);
  console.log(`Argentina verified (TV + Radios): ${argFinal.length}`);
  console.log(`Radios Argentina verified: ${radiosFinal.length}`);
  console.log(`Mirror failover groups: ${Object.keys(mirrorsMap).length}`);
  console.log("Category breakdown:", JSON.stringify(catSummary, null, 2));
}

function rebuildFromLocal() {
  console.log("[rebuild-from-local] Reading live_channels.json and rebuilding without foreign countries...");
  const raw = JSON.parse(fs.readFileSync(LIVE_JSON_PATH, "utf8"));
  let prevSources = [];
  try {
    const oldMeta = JSON.parse(fs.readFileSync(SOURCES_JSON_PATH, "utf8"));
    if (Array.isArray(oldMeta.sources)) {
      prevSources = oldMeta.sources.filter((s) => s && !/(pluto|plex|samsung|iptv_uy|streams_uy|iptv_cl|streams_cl|free_cl|iptv_py|streams_py|free_py|iptv_bo|streams_bo|iptv_pe|streams_pe|free_pe|iptv_ec|streams_ec|iptv_co|streams_co|iptv_ve|streams_ve|free_ve)/i.test(String(s.tag || "") + " " + String(s.url || "")));
    }
  } catch (_) {}

  writeAllOutputs(raw, prevSources);
}

function selectBalancedModernCandidates(rawList, limit = 750) {
  const rankCand = (c) => {
    const httpsScore = isHttpsDomainUrl(c.streamUrl) ? 0 : 2;
    const langScore = /(\.es|\.ar|\.mx|\.co|\.cl|\.pe|spa|latam|espa|cine|peli|deport|infant|docu|runtime|rakuten|freetv)/i.test(`${c.tvgId || ""} ${c.title || ""} ${c.streamUrl || ""}`) ? 0 : 1;
    return httpsScore + langScore;
  };
  const buckets = new Map();
  for (const c of rawList) {
    const cat = c.forcedCategory || classifyThematicCategory(c);
    if (!buckets.has(cat)) buckets.set(cat, []);
    buckets.get(cat).push(c);
  }
  const queues = Array.from(buckets.values()).map((arr) =>
    arr.slice().sort((a, b) => rankCand(a) - rankCand(b))
  );
  const selected = [];
  let cursor = 0;
  while (selected.length < limit) {
    let pushed = false;
    for (const q of queues) {
      if (cursor < q.length && selected.length < limit) {
        selected.push(q[cursor]);
        pushed = true;
      }
    }
    if (!pushed) break;
    cursor++;
  }
  return selected;
}

async function mergeNewSources() {
  console.log("[merge-new] Loading existing live_channels.json, stripping classics & foreign countries...");
  const rawExisting = JSON.parse(fs.readFileSync(LIVE_JSON_PATH, "utf8"));
  const baseList = normalizeChannelPoolCategory(rawExisting);

  const existingUrls = new Set(baseList.map((c) => c.streamUrl.trim()));
  const existingThematicNames = new Set(
    baseList.filter((c) => c.category !== "Argentina" && c.category !== "Radios Argentina")
      .map((c) => `${c.category}|${String(c.title || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`)
  );
  const existingRadioNames = new Set(
    baseList.filter((c) => c.category === "Radios Argentina")
      .map((c) => String(c.title || "").toLowerCase().replace(/[^a-z0-9]/g, ""))
  );
  const usedIds = new Set(baseList.map((c) => c.id));
  let extraIdCounter = 8000;
  function allocNewId() {
    while (usedIds.has("tv_" + extraIdCounter)) extraIdCounter++;
    const nid = "tv_" + extraIdCounter++;
    usedIds.add(nid);
    return nid;
  }

  const newSources = [
    ...GITHUB_SOURCES.fast,
    ...GITHUB_SOURCES.argentina_extra,
    ...GITHUB_SOURCES.argentina_official_tv,
    ...GITHUB_SOURCES.radios,
    ...GITHUB_SOURCES.modern_categories
  ];

  console.log("[merge-new] Fetching FAST (LG ES/AR/LATAM/CO/CL/PE, Xumo), official Arg TV/Radios & modern iptv-org categories...");
  const newSourceStats = [];
  const fetched = await Promise.all(
    newSources.map(async (src) => {
      const raw = await fetchTextSource(src.url);
      const parsed = parseM3uText(raw, src.tag, {
        platform: src.platform || "",
        region: src.region || "",
        forcedCategory: src.forcedCategory || ""
      });
      newSourceStats.push({ tag: src.tag, url: src.url, fetchedCount: parsed.length });
      return { src, parsed };
    })
  );

  const argOfficialCands = [];
  const radioCandsMap = new Map();
  const fastVariantCands = [];
  const modernCategoryPool = [];
  const seenCandUrls = new Set();

  for (const { src, parsed } of fetched) {
    if (src.tag === "annasophia_tv_official") {
      for (const c of parsed) {
        if (!isOfficialPublicArgTvItem(c)) continue;
        const normC = normalizeOfficialArgTvCandidate(c);
        const u = normC.streamUrl.trim();
        if (existingUrls.has(u) || seenCandUrls.has(u) || isClassicOrRetroChannel(normC)) continue;
        seenCandUrls.add(u);
        argOfficialCands.push(normC);
      }
      continue;
    }
    if (src.tag === "annasophia_radios") {
      for (const c of parsed) {
        if (!isOfficialPublicRadioItem(c)) continue;
        const normR = normalizeOfficialRadioCandidate(c);
        const rKey = normR.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!rKey || existingRadioNames.has(rKey) || existingUrls.has(normR.streamUrl.trim())) continue;
        const prev = radioCandsMap.get(rKey);
        if (!prev || (!/^https:\/\//i.test(prev.streamUrl) && /^https:\/\//i.test(normR.streamUrl))) {
          radioCandsMap.set(rKey, normR);
        }
      }
      continue;
    }
    for (const c of parsed) {
      if (isForeignLocalLgChannel(c.title) || isClassicOrRetroChannel(c) || hasNonLatinScript(c.title)) continue;
      const u = c.streamUrl.trim();
      if (existingUrls.has(u) || seenCandUrls.has(u)) continue;
      const estCat = classifyThematicCategory(c);
      const estNorm = `${estCat}|${c.title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      if (existingThematicNames.has(estNorm)) continue;
      seenCandUrls.add(u);
      if (src.forcedCategory) modernCategoryPool.push(c);
      else fastVariantCands.push(c);
    }
  }

  const radioCands = Array.from(radioCandsMap.values());
  const modernCategoryCands = selectBalancedModernCandidates(modernCategoryPool, 750);
  console.log(`[merge-new] Verifying ArgTV (${argOfficialCands.length}), Radios (${radioCands.length}), FAST (${fastVariantCands.length}), Modern Cats (${modernCategoryCands.length}/${modernCategoryPool.length})...`);

  const [resArgOff, resRadios, resFast, resModern] = await Promise.all([
    runPool(argOfficialCands, 25, async (c) => {
      const v = await verifyCandidate(c, "deep");
      return v ? { c, v } : null;
    }),
    runPool(radioCands, 25, async (c) => {
      const v = await verifyCandidate(c, "fast");
      return v ? { c, v } : null;
    }),
    runPool(fastVariantCands, 80, async (c) => {
      const v = await verifyCandidate(c, "variant");
      return v ? { c, v } : null;
    }),
    runPool(modernCategoryCands, 90, async (c) => {
      const v = await verifyCandidate(c, "fast");
      return v ? { c, v } : null;
    })
  ]);

  const verifiedNew = [
    ...resArgOff.filter(Boolean),
    ...resRadios.filter(Boolean),
    ...resFast.filter(Boolean),
    ...resModern.filter(Boolean)
  ];
  console.log(`[merge-new] Verified new items: ArgTV=${resArgOff.filter(Boolean).length}, Radios=${resRadios.filter(Boolean).length}, FAST=${resFast.filter(Boolean).length}, ModernCats=${resModern.filter(Boolean).length}`);

  const addedObjs = [];
  for (const { c, v } of verifiedNew) {
    if (isClassicOrRetroChannel(c) || isForeignLocalLgChannel(c.title) || hasNonLatinScript(c.title)) continue;
    let cat = c.forcedCategory ? c.forcedCategory : mapGeneralCategory(c);
    if (isOtherCountryCategory(cat)) continue;
    if (cat === "Radios Argentina") {
      const rKey = c.title.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (existingRadioNames.has(rKey)) continue;
      existingRadioNames.add(rKey);
    } else if (cat !== "Argentina") {
      const normKey = `${cat}|${c.title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      if (existingThematicNames.has(normKey)) continue;
      existingThematicNames.add(normKey);
    }
    const obj = {
      id: allocNewId(),
      channelNumber: 101,
      title: c.title,
      category: cat,
      description: c.description || (cat === "Radios Argentina" ? `${c.title} en vivo (Radio Argentina).` : `Transmisión en vivo de ${c.title}.`),
      posterUrl: c.logo || "",
      streamUrl: c.streamUrl,
      rating: v.rating || "HD",
      score: cat === "Argentina" ? "9.7" : (c.platform ? "9.4" : "9.0")
    };
    if (c.tvgId) obj.tvgId = c.tvgId;
    if (c.userAgent) obj.userAgent = c.userAgent;
    if (c.referrer) obj.referrer = c.referrer;
    if (v.needsProxy || c.platform) obj.needsProxy = true;
    if (cat === "Argentina") obj._argSub = classifyArgSub(c);
    addedObjs.push(obj);
  }

  const combined = [...baseList, ...addedObjs];
  let prevSources = [];
  try {
    const oldMeta = JSON.parse(fs.readFileSync(SOURCES_JSON_PATH, "utf8"));
    if (Array.isArray(oldMeta.sources)) {
      prevSources = oldMeta.sources.filter(
        (s) =>
          s &&
          !/(pluto|plex|samsung|iptv_uy|streams_uy|iptv_cl|streams_cl|free_cl|iptv_py|streams_py|free_py|iptv_bo|streams_bo|iptv_pe|streams_pe|free_pe|iptv_ec|streams_ec|iptv_co|streams_co|iptv_ve|streams_ve|free_ve)/i.test(String(s.tag || "") + " " + String(s.url || "")) &&
          !newSourceStats.some((ns) => ns.tag === s.tag)
      );
    }
  } catch (_) {}

  writeAllOutputs(combined, [...prevSources, ...newSourceStats]);
}

function isEligibleApkChannel(c) {
  if (!c || !c.streamUrl || !isStreamableUrl(c.streamUrl)) return false;
  const u = c.streamUrl.trim();
  let hostname = "";
  try {
    hostname = new URL(u).hostname.toLowerCase();
  } catch (_) {
    return false;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return false;
  if (isPlutoChannel(c) || isDisallowedStream(c) || isClassicOrRetroChannel(c)) return false;
  if (isOtherCountryCategory(c.category) || isForeignLocalLgChannel(c.title)) return false;
  if (hasNonLatinScript(c.title) || isAdultText(c.category, c.title)) return false;
  if (/(alwaysdata\.net|iptvperu\.tv|boldmss\.com|aynascope\.net|tvorb\.net|vaughnsoft\.net|trapemn\.tv|edge-apps\.net|manotv|nxtv\.com\.br|moderntv\.eu|bozztv\.com\/dvrfl|ssh101|workers\.dev)/i.test(u)) {
    return false;
  }
  const isOfficialFastCdn = /(amagi\.tv|wurl\.com|ottera\.tv|xumo)/i.test(u);
  if (!isOfficialFastCdn && /\b(hbo|cinemax|espn|dazn|fox\s*sports|tnt\s*sports|tyc\s*sports|dsports|directv|axn|warner|star\s*channel|disney\s*(channel|jr|xd)|cartoon\s*network|nickelodeon|a&e|history\s*channel|discovery\s*(channel|kids|turbo|home)|nat\s*geo|national\s*geographic|amc\b|tnt\b|space\b|studio\s*universal|universal\s*tv|paramount\s*network|cinecanal|golden\b|fx\b|syfy|tlc\b|animal\s*planet|lifetime|comedy\s*central|mtv\s*(latin|hits|live|00s|80s|90s))\b/i.test(`${c.title || ""} ${c.description || ""}`)) {
    return false;
  }
  return true;
}

async function mergeFromApk() {
  console.log("[merge-apk] Loading current Web live_channels.json & APK assets/live_channels.json...");
  if (!fs.existsSync(APK_SOURCE_JSON_PATH)) {
    throw new Error("Missing APK source file: " + APK_SOURCE_JSON_PATH);
  }
  const rawExisting = JSON.parse(fs.readFileSync(LIVE_JSON_PATH, "utf8"));
  const baseList = normalizeChannelPoolCategory(rawExisting);
  const apkRaw = JSON.parse(fs.readFileSync(APK_SOURCE_JSON_PATH, "utf8"));

  const existingUrls = new Set(baseList.map((c) => c.streamUrl.trim()));
  const existingKeys = new Set(
    baseList.map((c) => `${c.category}|${String(c.title || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`)
  );
  const usedIds = new Set(baseList.map((c) => c.id));
  let extraIdCounter = 12000;
  function allocNewId() {
    while (usedIds.has("tv_" + extraIdCounter)) extraIdCounter++;
    const nid = "tv_" + extraIdCounter++;
    usedIds.add(nid);
    return nid;
  }

  const argCands = [];
  const thematicCands = [];
  const seenUrls = new Set();
  const seenKeys = new Set();

  for (const rawCh of apkRaw) {
    if (!isEligibleApkChannel(rawCh)) continue;
    const u = rawCh.streamUrl.trim();
    if (existingUrls.has(u) || seenUrls.has(u)) continue;

    const cleanTitle = cleanImportedTitle(rawCh.title);
    if (!cleanTitle) continue;
    const cand = {
      title: cleanTitle,
      tvgId: String(rawCh.tvgId || ""),
      logo: String(rawCh.posterUrl || "").trim(),
      origCategory: String(rawCh.category || "").trim(),
      groupTitle: String(rawCh.category || "").trim(),
      description: String(rawCh.description || "").trim(),
      streamUrl: u,
      userAgent: rawCh.userAgent || "",
      referrer: rawCh.referrer || "",
      rating: rawCh.rating || "HD",
      score: rawCh.score || "9.0"
    };

    const isArg = cand.origCategory === "Argentina" || inferSouthAmericanCountry(cand) === "Argentina";
    const targetCat = isArg ? "Argentina" : classifyThematicCategory(cand);
    if (isOtherCountryCategory(targetCat) || targetCat === "Adultos") continue;

    const k = `${targetCat}|${cleanTitle.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    if (!k || existingKeys.has(k) || seenKeys.has(k)) continue;
    seenUrls.add(u);
    seenKeys.add(k);
    cand._targetCat = targetCat;
    if (isArg) argCands.push(cand);
    else thematicCands.push(cand);
  }

  console.log(`[merge-apk] Eligible APK candidates -> Argentina: ${argCands.length}, Thematic: ${thematicCands.length}`);
  const [resArg, resThem] = await Promise.all([
    runPool(argCands, 30, async (c) => {
      const v = await verifyCandidate(c, "deep");
      return v ? { c, v } : null;
    }),
    runPool(thematicCands, 90, async (c) => {
      const v = await verifyCandidate(c, "fast");
      return v ? { c, v } : null;
    })
  ]);

  const verifiedArg = resArg.filter(Boolean);
  const verifiedThem = resThem.filter(Boolean);
  console.log(`[merge-apk] Live verified from APK -> Argentina: ${verifiedArg.length}/${argCands.length}, Thematic: ${verifiedThem.length}/${thematicCands.length}`);

  const addedObjs = [];
  for (const { c, v } of [...verifiedArg, ...verifiedThem]) {
    const obj = {
      id: allocNewId(),
      channelNumber: 101,
      title: c.title,
      category: c._targetCat,
      description: c.description || `Transmisión en vivo de ${c.title}.`,
      posterUrl: c.logo || "",
      streamUrl: c.streamUrl,
      rating: v.rating || c.rating || "HD",
      score: c._targetCat === "Argentina" ? "9.5" : "9.0"
    };
    if (c.tvgId) obj.tvgId = c.tvgId;
    if (c.userAgent) obj.userAgent = c.userAgent;
    if (c.referrer) obj.referrer = c.referrer;
    if (v.needsProxy) obj.needsProxy = true;
    if (c._targetCat === "Argentina") obj._argSub = classifyArgSub(c);
    addedObjs.push(obj);
  }

  console.log("[merge-apk] Sample added Argentina:", addedObjs.filter(x => x.category === "Argentina").slice(0, 15).map(x => x.title));

  const apkStat = {
    tag: "apk_mariantv_plus",
    url: "APK:Mariantv_plus/assets/live_channels.json",
    fetchedCount: apkRaw.length,
    verifiedAdded: addedObjs.length
  };
  let prevSources = [];
  try {
    const oldMeta = JSON.parse(fs.readFileSync(SOURCES_JSON_PATH, "utf8"));
    if (Array.isArray(oldMeta.sources)) {
      prevSources = oldMeta.sources.filter((s) => s && s.tag !== "apk_mariantv_plus");
    }
  } catch (_) {}

  writeAllOutputs([...baseList, ...addedObjs], [...prevSources, apkStat]);
}

async function main() {
  if (process.argv.includes("--rebuild-from-local")) {
    return rebuildFromLocal();
  }
  if (process.argv.includes("--merge-new")) {
    return mergeNewSources();
  }
  if (process.argv.includes("--merge-apk")) {
    return mergeFromApk();
  }

  console.log("[1/6] Loading existing live_channels.json...");
  let existing = [];
  try {
    existing = JSON.parse(fs.readFileSync(LIVE_JSON_PATH, "utf8"));
  } catch (_) {}

  const candidates = new Map();
  function addCand(c) {
    if (!c || !c.streamUrl || !isStreamableUrl(c.streamUrl) || isPlutoChannel(c) || isDisallowedStream(c)) return;
    if (isOtherCountryCategory(c.origCategory) || isOtherCountryCategory(c.country) || isForeignLocalLgChannel(c.title) || isClassicOrRetroChannel(c) || hasNonLatinScript(c.title)) return;
    const key = c.streamUrl.trim();
    const prev = candidates.get(key);
    if (!prev) {
      candidates.set(key, Object.assign({}, c, { streamUrl: key }));
    } else {
      if (!prev.logo && c.logo) prev.logo = c.logo;
      if (!prev.userAgent && c.userAgent) prev.userAgent = c.userAgent;
      if (!prev.referrer && c.referrer) prev.referrer = c.referrer;
      if (!prev.description && c.description) prev.description = c.description;
      if (!prev.existingId && c.existingId) prev.existingId = c.existingId;
      if (!prev.tvgId && c.tvgId) prev.tvgId = c.tvgId;
      if (!prev.country && c.country) prev.country = c.country;
      if (!prev.platform && c.platform) prev.platform = c.platform;
      if (!prev.forcedCategory && c.forcedCategory) prev.forcedCategory = c.forcedCategory;
    }
  }

  for (const e of existing) {
    if (!e || !e.streamUrl || isPlutoChannel(e) || isDisallowedStream(e)) continue;
    const origCat = String(e.category || "").trim();
    if (isOtherCountryCategory(origCat) || isForeignLocalLgChannel(e.title) || isClassicOrRetroChannel(e) || hasNonLatinScript(e.title)) continue;
    addCand({
      existingId: String(e.id || ""),
      tvgId: String(e.tvgId || ""),
      title: String(e.title || "").trim(),
      logo: String(e.posterUrl || "").trim(),
      origCategory: origCat,
      groupTitle: origCat,
      description: String(e.description || "").trim(),
      streamUrl: String(e.streamUrl).trim(),
      userAgent: e.userAgent || "",
      referrer: e.referrer || "",
      rating: e.rating || "HD",
      score: e.score || "8.8",
      sourceTag: "existing",
      country: origCat === "Argentina" ? "Argentina" : ""
    });
  }

  console.log("[2/6] Fetching GitHub Argentina, Official Mirrors/Radios, FAST & Modern Category M3U lists...");
  const sourceStats = [];

  const fetchBatch = async (list, extraMapper) => {
    return Promise.all(
      list.map(async (src) => {
        const raw = await fetchTextSource(src.url);
        const parsed = parseM3uText(raw, src.tag, extraMapper ? extraMapper(src) : {});
        sourceStats.push({ tag: src.tag, url: src.url, fetchedCount: parsed.length });
        return { src, parsed };
      })
    );
  };

  const [argBatches, argExtraBatches, argOfficialBatches, radioBatches, fastBatches, modernBatches, latamBatches] = await Promise.all([
    fetchBatch(GITHUB_SOURCES.argentina, (s) => ({ country: s.country })),
    fetchBatch(GITHUB_SOURCES.argentina_extra),
    fetchBatch(GITHUB_SOURCES.argentina_official_tv),
    fetchBatch(GITHUB_SOURCES.radios),
    fetchBatch(GITHUB_SOURCES.fast, (s) => ({ platform: s.platform, region: s.region })),
    fetchBatch(GITHUB_SOURCES.modern_categories, (s) => ({ forcedCategory: s.forcedCategory })),
    fetchBatch(GITHUB_SOURCES.latam_spa)
  ]);

  for (const b of argBatches) for (const c of b.parsed) addCand(c);
  for (const b of argExtraBatches) for (const c of b.parsed) addCand(c);
  for (const b of argOfficialBatches) {
    for (const c of b.parsed) {
      if (isOfficialPublicArgTvItem(c)) addCand(normalizeOfficialArgTvCandidate(c));
    }
  }
  for (const b of modernBatches) for (const c of b.parsed) addCand(c);
  for (const b of latamBatches) for (const c of b.parsed) addCand(c);

  const radioPoolMap = new Map();
  for (const b of radioBatches) {
    for (const c of b.parsed) {
      if (!isOfficialPublicRadioItem(c)) continue;
      const normR = normalizeOfficialRadioCandidate(c);
      const rKey = normR.title.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!rKey) continue;
      const prev = radioPoolMap.get(rKey);
      if (!prev || (!/^https:\/\//i.test(prev.streamUrl) && /^https:\/\//i.test(normR.streamUrl))) {
        radioPoolMap.set(rKey, normR);
      }
    }
  }

  const allOpen = Array.from(candidates.values());
  const argCands = [];
  const otherCands = [];

  for (const c of allOpen) {
    if (String(c.origCategory || "").toLowerCase() === "radios argentina") {
      const rKey = c.title.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (rKey && !radioPoolMap.has(rKey)) radioPoolMap.set(rKey, c);
      continue;
    }
    const sa = inferSouthAmericanCountry(c);
    if (sa === "Argentina" && !c.forcedCategory) {
      c.country = "Argentina";
      argCands.push(c);
    } else {
      otherCands.push(c);
    }
  }
  const radioCands = Array.from(radioPoolMap.values());

  console.log(`[3/6] Candidates -> Argentina TV: ${argCands.length}, Radios AR: ${radioCands.length}, Modern/Thematic: ${otherCands.length}`);

  const fastVerifiedItems = [];
  const fastSeenNorm = new Set();

  for (const { src, parsed } of fastBatches) {
    const cleanFast = parsed.filter((c) => !isForeignLocalLgChannel(c.title) && !isClassicOrRetroChannel(c) && !hasNonLatinScript(c.title));
    const res = await runPool(cleanFast, 70, async (c) => {
      const v = await verifyCandidate(c, "variant");
      return v ? { c, v } : null;
    });
    const okList = res.filter(Boolean);
    console.log(`[3/6] FAST live check [${src.tag}]: ${okList.length}/${cleanFast.length} verified`);
    for (const { c, v } of okList) {
      const cat = classifyThematicCategory(c);
      const norm = `${cat}|${c.title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      if (!norm || fastSeenNorm.has(norm)) continue;
      fastSeenNorm.add(norm);
      fastVerifiedItems.push({
        title: c.title,
        tvgId: c.tvgId,
        logo: c.logo,
        category: cat,
        streamUrl: c.streamUrl,
        rating: v.rating || "HD",
        description: `${c.title} en vivo gratis HD.`
      });
    }
  }

  console.log("[4/6] Deep-verifying Argentina (manifest + variant + segment) & Radios Argentina...");
  const [argResults, radioResults] = await Promise.all([
    runPool(argCands, 40, async (c) => {
      const v = await verifyCandidate(c, "deep");
      return v ? { c, v } : null;
    }),
    runPool(radioCands, 30, async (c) => {
      const v = await verifyCandidate(c, "fast");
      return v ? { c, v } : null;
    })
  ]);
  const verifiedArg = argResults.filter(Boolean);
  const verifiedRadios = radioResults.filter(Boolean);
  console.log(`[4/6] Argentina TV verified: ${verifiedArg.length}/${argCands.length}, Radios: ${verifiedRadios.length}/${radioCands.length}`);

  const prioritizedOther = otherCands
    .slice()
    .sort((a, b) => {
      const rank = (x) =>
        x.sourceTag === "nicor_arglo" ? 0 :
        x.forcedCategory ? 1 :
        x.sourceTag === "existing" ? 2 :
        x.sourceTag === "open_atlas_spa" ? 3 :
        x.sourceTag === "iptv_latam" ? 4 :
        x.sourceTag === "tdt" ? 5 : 6;
      return rank(a) - rank(b);
    })
    .slice(0, 2400);
  console.log(`[4/6] Verifying ${prioritizedOther.length} thematic LATAM/Spanish channels...`);
  let genDone = 0;
  const otherResults = await runPool(prioritizedOther, 120, async (c) => {
    const v = await verifyCandidate(c, "fast");
    genDone++;
    if (genDone % 500 === 0) console.log(`[4/6] Thematic progress: ${genDone}/${prioritizedOther.length}`);
    return v ? { c, v } : null;
  });
  const verifiedOther = otherResults.filter(Boolean);
  console.log(`[4/6] Thematic verified: ${verifiedOther.length}/${prioritizedOther.length}`);

  const finalList = [];
  const usedIds = new Set();
  let seqNum = 101;
  let extraIdCounter = 5000;

  function allocId(cand) {
    if (cand.existingId && !usedIds.has(cand.existingId)) {
      usedIds.add(cand.existingId);
      return cand.existingId;
    }
    while (usedIds.has("tv_" + extraIdCounter)) extraIdCounter++;
    const nid = "tv_" + extraIdCounter++;
    usedIds.add(nid);
    return nid;
  }

  verifiedArg.sort((a, b) => {
    const pa = argPriority(a.c);
    const pb = argPriority(b.c);
    if (pa !== pb) return pa - pb;
    const ha = isHttpsDomainUrl(a.c.streamUrl) ? 0 : 1;
    const hb = isHttpsDomainUrl(b.c.streamUrl) ? 0 : 1;
    if (ha !== hb) return ha - hb;
    return a.v.latencyMs - b.v.latencyMs;
  });

  const argNameCounts = new Map();
  for (const { c, v } of verifiedArg) {
    const normTitle = c.title.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]|[^a-z0-9]/g, "");
    const count = argNameCounts.get(normTitle) || 0;
    const isTop = argPriority(c) < 100;
    if (count >= (isTop ? 2 : 1)) continue;
    argNameCounts.set(normTitle, count + 1);

    const obj = {
      id: allocId(c),
      channelNumber: seqNum++,
      title: c.title,
      category: "Argentina",
      description: c.description || `Transmisión en vivo de ${c.title} (Argentina).`,
      posterUrl: c.logo || "",
      streamUrl: c.streamUrl,
      rating: v.rating || "HD",
      score: isTop ? "9.7" : "9.0"
    };
    if (c.tvgId) obj.tvgId = c.tvgId;
    if (c.userAgent) obj.userAgent = c.userAgent;
    if (c.referrer) obj.referrer = c.referrer;
    if (v.needsProxy) obj.needsProxy = true;
    obj._argSub = classifyArgSub(c);
    finalList.push(obj);
  }

  for (const { c, v } of verifiedRadios) {
    const obj = {
      id: allocId(c),
      channelNumber: seqNum++,
      title: c.title,
      category: "Radios Argentina",
      description: `${c.title} en vivo (Radio Argentina).`,
      posterUrl: c.logo || "",
      streamUrl: c.streamUrl,
      rating: v.rating || "AUDIO",
      score: "9.2"
    };
    if (c.tvgId) obj.tvgId = c.tvgId;
    if (v.needsProxy) obj.needsProxy = true;
    finalList.push(obj);
  }

  for (const f of fastVerifiedItems) {
    const obj = {
      id: allocId(f),
      channelNumber: seqNum++,
      title: f.title,
      category: f.category,
      description: f.description,
      posterUrl: f.logo || "",
      streamUrl: f.streamUrl,
      rating: f.rating || "HD",
      score: "9.4",
      needsProxy: true
    };
    if (f.tvgId) obj.tvgId = f.tvgId;
    finalList.push(obj);
  }

  verifiedOther.sort((a, b) => {
    const ha = isHttpsDomainUrl(a.c.streamUrl) ? 0 : 1;
    const hb = isHttpsDomainUrl(b.c.streamUrl) ? 0 : 1;
    if (ha !== hb) return ha - hb;
    return a.v.latencyMs - b.v.latencyMs;
  });

  const seenOther = new Set();
  for (const { c, v } of verifiedOther) {
    if (isClassicOrRetroChannel(c) || isForeignLocalLgChannel(c.title) || hasNonLatinScript(c.title)) continue;
    const cat = c.forcedCategory ? c.forcedCategory : mapGeneralCategory(c);
    if (isOtherCountryCategory(cat)) continue;
    const norm = (c.title + "|" + cat).toLowerCase().replace(/\s+/g, "");
    if (seenOther.has(norm) && c.sourceTag !== "existing") continue;
    seenOther.add(norm);

    const obj = {
      id: allocId(c),
      channelNumber: seqNum++,
      title: c.title,
      category: cat,
      description: c.description || `Transmisión en vivo de ${c.title}.`,
      posterUrl: c.logo || "",
      streamUrl: c.streamUrl,
      rating: v.rating || "HD",
      score: c.score || "8.9"
    };
    if (c.tvgId) obj.tvgId = c.tvgId;
    if (c.userAgent) obj.userAgent = c.userAgent;
    if (c.referrer) obj.referrer = c.referrer;
    if (v.needsProxy) obj.needsProxy = true;
    finalList.push(obj);
  }

  console.log("[5/6] Writing outputs...");
  writeAllOutputs(finalList, sourceStats);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
