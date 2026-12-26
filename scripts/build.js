const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const { SIGNUP_CSS, SIGNUP_SCRIPT, SIGNUP_HEADING, SIGNUP_PITCH, signupHtml } = require("./signup");
const { fetchTopFromHourly } = require("./hourly-top");

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const doRequest = (reqUrl) => {
      https.get(reqUrl, { headers: { "User-Agent": "WikiPop/1.0 (GitHub Pages; daily top article)" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          doRequest(res.headers.location);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${reqUrl}`));
          res.resume();
          return;
        }
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try { resolve(JSON.parse(data)); }
          catch (e) { reject(e); }
        });
      }).on("error", reject);
    };
    doRequest(url);
  });
}

const DATA_FILE = path.join(__dirname, "..", "data", "articles.json");
const FEATURED_FILE = path.join(__dirname, "..", "data", "featured-entries.json");
const FEATURED_INDEX_FILE = path.join(__dirname, "..", "data", "featured-index.json");
const OUTPUT_FILE = path.join(__dirname, "..", "index.html");
const ARCHIVE_FILE = path.join(__dirname, "..", "archive.html");
const FEATURED_PAGE_FILE = path.join(__dirname, "..", "featured.html");
const RSS_FILE = path.join(__dirname, "..", "feed.xml");
const TEMPLATE_FILE = path.join(__dirname, "..", "template.html");
const ARCHIVE_TEMPLATE_FILE = path.join(__dirname, "..", "template-archive.html");
const CHANGELOG_TEMPLATE_FILE = path.join(__dirname, "..", "template-changelog.html");
const CHANGELOG_FILE = path.join(__dirname, "..", "changelog.html");
const DAY_DIR = path.join(__dirname, "..", "day");
const DAY_TEMPLATE_FILE = path.join(__dirname, "..", "template-day.html");
const SITEMAP_FILE = path.join(__dirname, "..", "sitemap.xml");
const LLMS_FULL_FILE = path.join(__dirname, "..", "llms-full.txt");
const WHY_FILE = path.join(__dirname, "..", "data", "why.json");
const LOOKBACK_DAYS = 30;
const RECENT_LIMIT = 10; // how many to show on homepage
const TOP_N = 10; // how many top articles to capture per day for per-day pages

// Site base URL — used only for absolute fields where the spec requires it
// (canonical, OG, sitemap, JSON-LD). Internal links stay relative.
// CHANGE THIS LINE when migrating to a new domain.
const BASE_URL = "https://wikipop.sowin.io";

// Pages to skip — these are meta/special pages, not real articles
const SKIP_PREFIXES = [
  "Main_Page",
  "Special:",
  "Wikipedia:",
  "Portal:",
  "Help:",
  "Template:",
  "Category:",
  "File:",
  "Talk:",
  "User:",
  "MediaWiki:",
  "Draft:",
  "Module:",
];

// Exact titles to always skip
const SKIP_EXACT = [
  ".xxx",
  ".xyz",
];

function shouldSkip(title) {
  // Case-insensitive: Wikimedia sometimes reports "category:..." in lowercase.
  const lower = title.toLowerCase();
  return SKIP_PREFIXES.some((p) => lower.startsWith(p.toLowerCase()))
    || SKIP_EXACT.includes(title);
}

async function fetchTopArticles(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");

  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${year}/${month}/${day}`;
  const data = await httpGet(url);
  return data.items[0].articles;
}

async function fetchArticleSummary(title) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  return httpGet(url);
}

// Fallback image for articles with no lead image: the first gallery image
// that appears further down the article (e.g. an infobox-less page with a
// photo in the body). Returns a thumbnail URL or null.
async function fetchFirstArticleImage(title) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(title)}`;
  const data = await httpGet(url);
  const item = (data.items || []).find((i) => i.type === "image" && i.showInGallery && i.srcset && i.srcset.length);
  if (!item) return null;
  const src = item.srcset[0].src;
  return src.startsWith("//") ? `https:${src}` : src;
}

// Summary thumbnail, falling back to the first image in the article body.
async function thumbnailFor(title, summary) {
  if (summary && summary.thumbnail) return summary.thumbnail.source;
  try {
    return await fetchFirstArticleImage(title);
  } catch (e) {
    return null;
  }
}

function loadArticles() {
  const raw = fs.readFileSync(DATA_FILE, "utf-8");
  return JSON.parse(raw);
}

function saveArticles(articles) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(articles, null, 2) + "\n");
}

// Titles picked within `days` of the reference date, on either side. Looking
// forward matters when backfilling an old gap: we shouldn't dedupe against
// picks from months later, but we also shouldn't repeat a neighbouring day.
function getRecentTitles(articles, days, referenceDate) {
  const ref = new Date(referenceDate || new Date());
  const cutoff = new Date(ref);
  cutoff.setUTCDate(cutoff.getUTCDate() - days);
  const upper = new Date(ref);
  upper.setUTCDate(upper.getUTCDate() + days);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const upperStr = upper.toISOString().slice(0, 10);

  return new Set(
    articles
      .filter((a) => a.date >= cutoffStr && a.date <= upperStr)
      .map((a) => a.title)
  );
}

function formatNumber(n) {
  return n.toLocaleString("en-US");
}

function formatDate(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatDateShort(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const month = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  const day = d.getUTCDate();
  return `${month} ${day}`;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// JSON-LD safety: prevent any embedded "</script" from breaking out of the script tag.
function escapeJsonLd(str) {
  return str.replace(/<\/script/gi, "<\\/script");
}

function jsonLd(obj) {
  return `<script type="application/ld+json">\n${escapeJsonLd(JSON.stringify(obj, null, 2))}\n</script>`;
}

// Slugify a Wikipedia title for use in URLs.
// Strips accents, lowercases, replaces underscores/non-alnum with hyphens, caps at 60 chars.
function slugify(title) {
  return title
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/_/g, "-").toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-").replace(/^-|-$/g, "")
    .slice(0, 60);
}

// Day directory name used in URLs: e.g. "2026-04-30-aubrey-plaza"
function dayDirName(article) {
  const slug = slugify(article.title);
  return slug ? `${article.date}-${slug}` : article.date;
}

function dayUrlPath(article) {
  return `day/${dayDirName(article)}/`;
}

function dayAbsoluteUrl(article) {
  return `${BASE_URL}/${dayUrlPath(article)}`;
}

// Month and year pages, e.g. month/2026-10/ and year/2026/
function monthKey(dateStr) {
  return dateStr.slice(0, 7);
}
function monthLabel(dateStr) {
  const d = new Date(dateStr.slice(0, 7) + "-01T00:00:00Z");
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
function monthUrlPath(dateStr) {
  return `month/${monthKey(dateStr)}/`;
}
function yearUrlPath(year) {
  return `year/${year}/`;
}

// "Why" bullets carry Markdown links; strip them for plain-text uses
// (meta descriptions, summaries).
function plainWhyText(text) {
  return text.replace(/\[([^\]]+)\]\((https:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g, "$1");
}

function trimAtWord(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:.]$/, "") + "…";
}

// Category column: Wikipedia's short description. Lists usually have none,
// so label them "List" instead of leaving the cell blank.
function categoryFor(a) {
  if (a.description) return a.description;
  return /^Lists?_of_/i.test(a.title) ? "List" : "";
}

// Homepage recent-archive row: keep title linking to Wikipedia (preserves
// landing-page click behavior), append a small ".day" link to the on-site
// per-day page so crawlers can find them from the homepage.
function buildArchiveRow(a) {
  const dayHref = dayUrlPath(a);
  return `
            <tr>
              <td class="archive-date">${formatDateShort(a.date)}</td>
              <td class="archive-title"><a href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.title.replace(/_/g, " "))}</a> <a href="${dayHref}" class="archive-day-link" aria-label="View top 10 for ${formatDate(a.date)}">·day</a></td>
              <td class="archive-category">${escapeHtml(categoryFor(a))}</td>
              <td class="archive-views">${formatNumber(a.views)}</td>
            </tr>`;
}

// Archive megapage row: title links to the internal per-day page (richer
// content). Adds a small "(Wikipedia)" secondary link for users who want
// to skip straight to Wikipedia.
function buildFullArchiveRow(a) {
  const dayHref = dayUrlPath(a);
  return `
            <tr>
              <td class="archive-date">${formatDateShort(a.date)}</td>
              <td class="archive-title"><a href="${dayHref}">${escapeHtml(a.title.replace(/_/g, " "))}</a><a href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer" class="archive-wiki-link" aria-label="Read on Wikipedia">↗</a></td>
              <td class="archive-category">${escapeHtml(categoryFor(a))}</td>
              <td class="archive-views">${formatNumber(a.views)}</td>
            </tr>`;
}

function buildChangelogPage() {
  const template = fs.readFileSync(CHANGELOG_TEMPLATE_FILE, "utf-8");
  return template
    .replace(/\{\{BASE_URL\}\}/g, () => BASE_URL)
    .replace(/\{\{CURRENT_YEAR\}\}/g, new Date().getUTCFullYear());
}

async function getFeaturedEntry() {
  if (!fs.existsSync(FEATURED_FILE)) return null;
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  const state = fs.existsSync(FEATURED_INDEX_FILE)
    ? JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"))
    : { index: 0 };
  const idx = state.index % entries.length;
  const entry = entries[idx];
  // Use cached extract/thumbnail if present (populated by ensureObscureSummaries),
  // otherwise fetch fresh from Wikipedia.
  if (entry.extract === undefined) {
    try {
      const wikiTitle = entry.url.replace("https://en.wikipedia.org/wiki/", "");
      const summary = await fetchArticleSummary(decodeURIComponent(wikiTitle));
      entry.extract = summary.extract || "";
      entry.thumbnail = await thumbnailFor(decodeURIComponent(wikiTitle), summary);
    } catch (e) {
      entry.extract = "";
    }
  } else if (!entry.thumbnail && !entry.imageChecked) {
    const wikiTitle = decodeURIComponent(entry.url.replace("https://en.wikipedia.org/wiki/", ""));
    entry.thumbnail = await thumbnailFor(wikiTitle, null);
  }
  return entry;
}

function advanceFeaturedIndex(dayStr) {
  if (!fs.existsSync(FEATURED_FILE)) return false;
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  const state = fs.existsSync(FEATURED_INDEX_FILE)
    ? JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"))
    : { index: 0 };
  
  // Guard on the newest *day* being pinned, not on the calendar date the build
  // runs: when two days land in the same UTC date (a late Wikimedia publish
  // caught up the next evening), each still needs its own entry.
  const todayStr = new Date().toISOString().slice(0, 10);
  if (state.lastDay !== dayStr) {
    state.index = (state.index + 1) % entries.length;
    state.lastAdvanced = todayStr;
    state.lastDay = dayStr;
    fs.writeFileSync(FEATURED_INDEX_FILE, JSON.stringify(state, null, 2) + "\n");
    return true;
  }
  return false;
}

function buildFeaturedPage() {
  if (!fs.existsSync(FEATURED_FILE)) return "";
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  const state = fs.existsSync(FEATURED_INDEX_FILE)
    ? JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"))
    : { index: 0 };
  const currentIdx = state.index % entries.length;

  // Show next 90 days of upcoming entries
  const today = new Date();
  const rows = [];
  for (let i = 0; i < 90; i++) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() + i);
    const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const entryIdx = (currentIdx + i) % entries.length;
    const entry = entries[entryIdx];
    const label = i === 0 ? " (today)" : "";
    rows.push(`<tr>
      <td style="padding:6px 12px;border-bottom:1px solid var(--border);color:var(--text-muted);font-size:0.85rem;white-space:nowrap;">${dateStr}${label}</td>
      <td style="padding:6px 12px;border-bottom:1px solid var(--border);font-size:0.85rem;color:var(--text-muted);">#${entryIdx}</td>
      <td style="padding:6px 12px;border-bottom:1px solid var(--border);"><a href="${escapeHtml(entry.url)}" target="_blank" rel="noopener" style="color:var(--text-bright);text-decoration:none;">${escapeHtml(entry.title)}</a></td>
    </tr>`);
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" type="image/png" sizes="192x192" href="/assets/favicon-192.png">
  <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Featured Entries — WikiPop</title>
  <meta name="robots" content="noindex, nofollow">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,700;9..144,800&family=Instrument+Sans:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root { --bg: #0f1114; --bg-raised: #181a1f; --text: #9ca3af; --text-bright: #e5e7eb; --text-muted: #6b7280; --border: #23262d; --accent: #c1272d; }
    html.light { --bg: #fafaf8; --bg-raised: #fff; --text: #4a4a4a; --text-bright: #1a1a1a; --text-muted: #888; --border: #e5e5e5; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: "Instrument Sans", sans-serif; background: var(--bg); color: var(--text); min-height: 100vh; }
    nav { display: flex; justify-content: space-between; align-items: center; padding: 1.5rem 2rem; }
    .logo { font-family: "Fraunces", serif; font-size: 1.25rem; font-weight: 700; color: var(--text-bright); text-decoration: none; }
    .logo span { color: var(--accent); }
    main { max-width: 700px; margin: 0 auto; padding: 0 2rem 4rem; }
    h1 { font-family: "Fraunces", serif; font-size: 1.5rem; color: var(--text-bright); margin-bottom: 0.5rem; }
    p.desc { color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.5rem; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; padding: 8px 12px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); border-bottom: 1px solid var(--border); }
  </style>
  <!-- Google tag (gtag.js) -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-SBPZDVN4FC"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-SBPZDVN4FC');
  </script>
  <script src="/assets/signup-tracking.js"></script>
</head>
<body>
  <nav><a href="index.html" class="logo">Wiki<span>Pop</span></a></nav>
  <main>
    <h1>Upcoming Featured Entries</h1>
    <p class="desc">Next 90 days. Current index: ${currentIdx} of ${entries.length}.</p>
    <table>
      <thead><tr><th>Date</th><th>Index</th><th>Article</th></tr></thead>
      <tbody>${rows.join("\n")}</tbody>
    </table>
  </main>
  <script>
    (function () { const saved = localStorage.getItem("theme"); if (saved === "light") document.documentElement.classList.add("light"); })();
  </script>
</body>
</html>`;
}

// "Why was everyone looking at this?" blurbs written by scripts/why.mjs.
function loadWhy() {
  return fs.existsSync(WHY_FILE) ? JSON.parse(fs.readFileSync(WHY_FILE, "utf-8")) : {};
}

function whyFor(why, article) {
  const e = why[article.date];
  return e && e.show && e.title === article.title && e.bullets && e.bullets.length ? e : null;
}

// Bullets carry Markdown links: [text](https://...). Everything else is escaped.
function renderWhyBullet(text) {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(/\[([^\]]+)\]\((https:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g)) {
    html += escapeHtml(text.slice(last, m.index));
    html += `<a href="${escapeHtml(m[2])}" target="_blank" rel="noopener noreferrer">${escapeHtml(m[1])}</a>`;
    last = m.index + m[0].length;
  }
  return html + escapeHtml(text.slice(last));
}

function buildWhyBox(entry) {
  if (!entry) return "";
  return `
            <div class="why-box">
              <div class="why-head">
                <h3 class="why-label">Why the popularity?</h3>
                <span class="ai-info">
                  <button type="button" class="ai-info-btn" aria-label="About this summary" aria-expanded="false">
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.2 6.1a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.6" r="0.9" fill="currentColor"/></svg>
                  </button>
                  <span class="ai-info-tip" role="tooltip">This summary is AI-generated and may contain errors. It's researched by Claude Sonnet 5.5 using web search and Wikipedia, then reviewed and rewritten by a separate Claude Sonnet 5.5 editor.</span>
                </span>
              </div>
              <ul>${entry.bullets.map((b) => `<li>${renderWhyBullet(b)}</li>`).join("")}</ul>
            </div>
            <script>
              (function () {
                var info = document.currentScript.previousElementSibling.querySelector(".ai-info");
                var btn = info.querySelector("button");
                function set(open) { info.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); }
                btn.addEventListener("click", function (e) { e.stopPropagation(); set(!info.classList.contains("open")); });
                document.addEventListener("click", function () { set(false); });
                document.addEventListener("keydown", function (e) { if (e.key === "Escape") set(false); });
              })();
            </script>`;
}

async function buildHtml(articles) {
  const today = articles.length > 0 ? articles[articles.length - 1] : null;
  const archive = [...articles].reverse().slice(1);
  const recentArchive = archive.slice(0, RECENT_LIMIT);

  const template = fs.readFileSync(TEMPLATE_FILE, "utf-8");

  // Build today's article section
  let todaySection = "";
  let todayJsonLd = "";
  if (today) {
    const dropCap = today.extract.charAt(0);
    const restOfExtract = today.extract.slice(1);
    const displayTitle = today.title.replace(/_/g, " ");

    todayJsonLd = jsonLd({
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      "headline": `${displayTitle}: WikiPop's pick for ${formatDate(today.date)}`,
      "datePublished": today.date,
      "dateModified": today.date,
      "image": today.thumbnail ? [today.thumbnail] : undefined,
      "description": today.description || today.extract.slice(0, 200),
      "url": `${BASE_URL}/`,
      "mainEntityOfPage": `${BASE_URL}/`,
      "publisher": { "@type": "Organization", "name": "WikiPop", "url": `${BASE_URL}/` },
      "about": { "@type": "Thing", "name": displayTitle, "sameAs": today.url },
      "interactionStatistic": {
        "@type": "InteractionCounter",
        "interactionType": "https://schema.org/ReadAction",
        "userInteractionCount": today.views
      }
    });

    todaySection = `
      <div class="hero-zone">
        <div class="comic-panel-woman">
          <img src="assets/eyes.png?v=2" alt="Comic illustration of a woman with glasses" width="768" height="1376">
        </div>

        <div class="article-panel">
          <div class="article-content">
            ${today.thumbnail ? `<a href="${escapeHtml(today.url)}" target="_blank" rel="noopener noreferrer" class="hero-thumb"><img src="${escapeHtml(today.thumbnail)}" alt="${escapeHtml(displayTitle)}"></a>` : ""}
            <div class="caption-wrapper">
              <div class="comic-caption">
                <h2 class="caption-title">${escapeHtml(displayTitle)}</h2>
                ${today.description ? `<div class="caption-desc">${escapeHtml(today.description)}</div>` : ""}
              </div>
            </div>
            <div class="article-extract">
              <p><span class="drop-cap">${dropCap}</span>${escapeHtml(restOfExtract)}</p>
            </div>
            <div style="clear: both;"></div>
            ${buildWhyBox(whyFor(loadWhy(), today))}
          </div>
          <div class="article-footer-strip">
            <a href="${escapeHtml(today.url)}" target="_blank" rel="noopener noreferrer" class="wiki-link">Read on Wikipedia &rarr;</a>
            <div class="strip-views">
              <span class="strip-views-number">${formatNumber(today.views)}</span>
              <span class="strip-views-label">views yesterday</span>
            </div>
          </div>
        </div>
      </div>`;
  } else {
    todaySection = `
        <div class="no-article">
          <h2>Today's article isn't ready yet</h2>
          <p>No article featured yet. Check back tomorrow!</p>
        </div>`;
  }

  // Build recent archive rows
  const archiveRows = recentArchive.map(buildArchiveRow).join("");
  const thisYear = today ? today.date.slice(0, 4) : String(new Date().getUTCFullYear());
  const moreLink = (archive.length > RECENT_LIMIT
    ? `<a href="archive.html" class="archive-more">View full archive (${archive.length} articles) &rarr;</a>`
    : "") + ` <a href="${yearUrlPath(thisYear)}" class="archive-more">Wikipedia's most-viewed of ${thisYear} &rarr;</a>`;

  // Build featured entry section. The signup pitch matches signup.js; the
  // homepage keeps its own wiggle styling in template.html.
  const featured = await getFeaturedEntry();
  let featuredSection = `
    <div class="fade-up">
      <div class="slanted-newsletter">
        <div class="slanted-heading">${SIGNUP_HEADING.replace('class="signup-red"', 'style="color: var(--red);"')}</div>
        <p class="slanted-sub">${SIGNUP_PITCH}</p>
        <form class="slanted-form" action="https://buttondown.com/api/emails/embed-subscribe/wikipop" method="post" data-placement="home">
          <input type="email" name="email" id="bd-email" placeholder="you@email.com" required class="slanted-input" aria-label="Email address" autocomplete="email">
          <button type="submit" class="slanted-btn">Subscribe</button>
        </form>
      </div>
    </div>`;

  if (featured) {
    const thumbHtml = featured.thumbnail
      ? `<a href="${escapeHtml(featured.url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(featured.thumbnail)}" alt="" class="v2-featured-img"></a>`
      : "";
    const extractText = featured.extract
      ? `<div class="v2-featured-text">${escapeHtml(featured.extract)} <a href="${escapeHtml(featured.url)}" target="_blank" rel="noopener noreferrer" class="v2-featured-readmore">Continue reading</a></div>`
      : "";
    featuredSection += `
    <div class="fade-up">
      <div class="v2-featured-box">
        <div class="v2-featured-content">
          <span class="v2-featured-label">OBSCURE WIKIPEDIA ENTRY OF THE DAY</span>
          <a href="${escapeHtml(featured.url)}" target="_blank" rel="noopener noreferrer" class="v2-featured-title">${escapeHtml(featured.title)}</a>
          ${extractText}
        </div>
        ${thumbHtml}
      </div>
    </div>`;
  }

  let html = template
    .replace("{{TODAY_SECTION}}", () => todaySection)
    .replace("{{FEATURED_SECTION}}", () => featuredSection)
    .replace("{{ARCHIVE_ROWS}}", () => archiveRows)
    .replace("{{ARCHIVE_MORE_LINK}}", () => moreLink)
    .replace("{{ARCHIVE_DISPLAY}}", () => recentArchive.length > 0 ? "block" : "none")
    .replace("{{TODAY_JSONLD}}", () => todayJsonLd)
    .replace(/\{\{BASE_URL\}\}/g, () => BASE_URL)
    .replace(/\{\{LATEST_YEAR\}\}/g, () => thisYear)
    .replace(/\{\{CURRENT_YEAR\}\}/g, new Date().getUTCFullYear().toString());

  return html;
}

function buildArchivePage(articles) {
  const all = [...articles].reverse();
  const template = fs.readFileSync(ARCHIVE_TEMPLATE_FILE, "utf-8");

  // Group rows by month with sticky headers
  const monthLabel = (dateStr) => {
    const d = new Date(dateStr + "T00:00:00Z");
    return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  };
  const rowParts = [];
  let currentMonth = "";
  for (const a of all) {
    const m = monthLabel(a.date);
    if (m !== currentMonth) {
      rowParts.push(`\n            <tr class="month-header"><td colspan="4"><a href="${monthUrlPath(a.date)}">${escapeHtml(m)}<span class="month-top">Top 25 &rarr;</span></a></td></tr>`);
      currentMonth = m;
    }
    rowParts.push(buildFullArchiveRow(a));
  }
  const rows = rowParts.join("");
  const years = [...new Set(all.map((a) => a.date.slice(0, 4)))];
  const yearLinks = years.map((y) => `<a href="${yearUrlPath(y)}" class="year-link">Most-viewed of ${y} &rarr;</a>`).join("");

  // ItemList JSON-LD for the most recent 30 articles (cap to keep page size sensible)
  const recentForLd = all.slice(0, 30);
  const archiveJsonLd = jsonLd({
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": "WikiPop Archive — recent days",
    "url": `${BASE_URL}/archive.html`,
    "numberOfItems": recentForLd.length,
    "itemListElement": recentForLd.map((a) => ({
      "@type": "ListItem",
      "url": dayAbsoluteUrl(a),
      "name": `${a.title.replace(/_/g, " ")} — ${formatDate(a.date)}`
    }))
  });

  return template
    .replace("{{ALL_ARCHIVE_ROWS}}", () => rows)
    .replace("{{TOTAL_ARTICLES}}", () => all.length.toString())
    .replace("{{ARCHIVE_JSONLD}}", () => archiveJsonLd)
    .replace("{{YEAR_LINKS}}", () => yearLinks)
    .replace("{{SIGNUP_CSS}}", () => SIGNUP_CSS)
    .replace("{{SIGNUP}}", () => signupHtml("archive", { compact: true }))
    .replace("{{SIGNUP_SCRIPT}}", () => SIGNUP_SCRIPT)
    .replace(/\{\{BASE_URL\}\}/g, () => BASE_URL)
    .replace("{{CURRENT_YEAR}}", new Date().getUTCFullYear().toString());
}

// =====================================================================
// Per-day page
// =====================================================================

// When an article above the pick was itself featured within LOOKBACK_DAYS
// (the rule pickFeatured applies), returns that earlier (or, for backfilled
// days, later) pick. Null means the data doesn't explain the skip.
function nearbyPick(title, date, picksByTitle) {
  const near = (picksByTitle.get(title) || []).filter((a) =>
    a.date !== date && Math.abs(Date.parse(a.date) - Date.parse(date)) <= LOOKBACK_DAYS * 864e5);
  if (!near.length) return null;
  const before = near.filter((a) => a.date < date);
  return before.length ? before[before.length - 1] : near[0];
}

function buildDayPage(article, prevArticle, nextArticle, obscureEntry, whyEntry, picksByTitle = new Map()) {
  const template = fs.readFileSync(DAY_TEMPLATE_FILE, "utf-8");
  const displayTitle = article.title.replace(/_/g, " ");
  const formattedDate = formatDate(article.date);
  // Shorter form for the speech bubble to fit comfortably (e.g. "Apr 27, 2026")
  const d = new Date(article.date + "T00:00:00Z");
  const speechDate = `${d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  const dropCap = (article.extract || "X").charAt(0);
  const restOfExtract = (article.extract || "").slice(1);

  const ogImage = article.thumbnail || `${BASE_URL}/assets/og-default.png`;
  const canonicalUrl = dayAbsoluteUrl(article);

  // Title leads with the topic people search for, not just the date. Pages
  // with a "why" blurb can promise the reason; the rest name the pick.
  const top10 = article.top10 || [];
  const pageTitle = whyEntry
    ? `Why ${displayTitle} was trending on Wikipedia (${speechDate})`
    : `${displayTitle} and Wikipedia's top 10 for ${speechDate}`;

  // Description: the first "why" sentence when there is one, otherwise the
  // top 3 article names + view counts. Either way it names the day's #1.
  const top1 = top10[0];
  const top1Name = top1 ? top1.title.replace(/_/g, " ") : "";
  const pickIsTop1 = !!top1 && top1.title === article.title;
  const descBits = top10.slice(0, 3).map((t) => {
    const name = t.title.replace(/_/g, " ");
    return `${name} (${formatViewsShort(t.views)} views)`;
  });
  let metaDescription;
  if (whyEntry) {
    metaDescription = trimAtWord(plainWhyText(whyEntry.bullets[0]), 150);
    if (!pickIsTop1) metaDescription += ` ${top1Name} was the day's #1 article (${formatViewsShort(top1.views)} views).`;
  } else if (top10.length > 0) {
    metaDescription = `The ${top10.length} most-viewed Wikipedia articles on ${formattedDate}: ${descBits.join(", ")}, and more.`;
  } else {
    metaDescription = `${displayTitle} was the top Wikipedia article on ${formattedDate} with ${formatNumber(article.views)} views.`;
  }

  // Answer at the top of the page: the day's #1 article, then where WikiPop's
  // pick ranked and, when we can tell, why the articles above it were passed over.
  const pickIndex = top10.findIndex((t) => t.title === article.title);
  let answer;
  if (!top1) {
    answer = `<strong>WikiPop's pick for ${escapeHtml(formattedDate)} was ${escapeHtml(displayTitle)}, with ${formatNumber(article.views)} views.</strong>${whyEntry ? " Here's why it spiked." : ""}`;
  } else if (pickIsTop1) {
    answer = `<strong>On ${escapeHtml(formattedDate)}, the most-viewed article on Wikipedia was ${escapeHtml(displayTitle)}, with ${formatNumber(article.views)} views.</strong> ${whyEntry ? "Here's why it spiked." : "The rest of the day's top 10 is below."}`;
  } else {
    const lead = `<strong>On ${escapeHtml(formattedDate)}, the most-viewed article on Wikipedia was ${escapeHtml(top1Name)}, with ${formatNumber(top1.views)} views.</strong>`;
    const above = pickIndex > 0 ? top10.slice(0, pickIndex) : [];
    const repeats = above.map((t) => nearbyPick(t.title, article.date, picksByTitle));
    if (above.length && repeats.every(Boolean)) {
      const earlier = repeats.every((r) => r.date < article.date);
      const when = earlier ? "in the past 30 days" : "within 30 days of this one";
      const dayLink = (r) => {
        const label = formatDate(r.date).replace(`, ${article.date.slice(0, 4)}`, "");
        return `<a href="../${dayDirName(r)}/">${escapeHtml(label)}</a>`;
      };
      let reason;
      if (above.length === 1) {
        reason = `It was ${earlier ? "already" : "also"} WikiPop's pick on ${dayLink(repeats[0])}, and we don't repeat an article within 30 days.`;
      } else if (above.length === 2) {
        reason = `It and #2, ${escapeHtml(above[1].title.replace(/_/g, " "))}, were both WikiPop's picks ${when}, and we don't repeat an article that soon.`;
      } else {
        const next = ["two", "three", "four", "five", "six", "seven", "eight", "nine"][above.length - 3] || above.length - 1;
        reason = `It and the next ${next} articles were all WikiPop's picks ${when}, and we don't repeat an article that soon.`;
      }
      answer = `${lead} ${reason} So WikiPop's pick is #${pickIndex + 1}, ${escapeHtml(displayTitle)}, with ${formatNumber(article.views)} views.${whyEntry ? " Here's why it spiked." : ""}`;
    } else {
      const rankText = pickIndex >= 0 ? `came in at #${pickIndex + 1}` : "drew attention too";
      answer = `${lead} WikiPop's pick, ${escapeHtml(displayTitle)}, ${rankText} with ${formatNumber(article.views)} views${whyEntry ? ". Here's why it spiked." : "."}`;
    }
  }

  // Hero article markup. The photo sits at the top; the original part
  // (answer + why) comes before the Wikipedia extract.
  const heroSection = `
      <div class="hero-zone">
        <div class="article-panel">
          <div class="article-content">
            ${article.thumbnail ? `<a href="${escapeHtml(article.url)}" target="_blank" rel="noopener noreferrer" class="hero-thumb"><img src="${escapeHtml(article.thumbnail)}" alt="${escapeHtml(displayTitle)}"></a>` : ""}
            <div class="day-hero-label">WikiPop's Pick · ${escapeHtml(formattedDate)}</div>
            <h1 class="day-hero-title">${escapeHtml(displayTitle)}</h1>
            ${article.description ? `<div class="day-hero-desc">${escapeHtml(article.description)}</div>` : ""}
            <p class="day-answer">${answer}</p>
            ${buildWhyBox(whyEntry)}
            <div class="article-extract">
              <p><span class="drop-cap">${escapeHtml(dropCap)}</span>${escapeHtml(restOfExtract)}</p>
            </div>
            <div style="clear: both;"></div>
          </div>
          <div class="article-footer-strip">
            <a href="${escapeHtml(article.url)}" target="_blank" rel="noopener noreferrer" class="wiki-link">Read on Wikipedia &rarr;</a>
            <div class="strip-views">
              <span class="strip-views-number">${formatNumber(article.views)}</span>
              <span class="strip-views-label">views that day</span>
            </div>
          </div>
        </div>
      </div>`;

  // Top-10 list
  let top10Section = "";
  if (top10.length > 0) {
    // Numbered by position in the list, not Wikimedia's raw rank (which
    // counts the Main Page and search pages), so it matches the summary above.
    const items = top10.map((t, i) => {
      const name = t.title.replace(/_/g, " ");
      const isPick = t.title === article.title;
      return `
        <li class="top10-item${isPick ? " top10-pick" : ""}">
          <span class="top10-rank">#${i + 1}</span>
          <div class="top10-body">
            <a href="${escapeHtml(t.url)}" target="_blank" rel="noopener noreferrer" class="top10-title">${escapeHtml(name)}</a>${isPick ? ` <span class="top10-pick-tag">WikiPop's pick</span>` : ""}
            ${t.description ? `<div class="top10-desc">${escapeHtml(t.description)}</div>` : ""}
          </div>
          <span class="top10-views">${formatNumber(t.views)}</span>
        </li>`;
    }).join("");
    top10Section = `
      <section class="top10-section">
        <h2>The full top 10 of ${escapeHtml(formattedDate)}</h2>
        <p class="top10-subtitle">The most-viewed Wikipedia articles that day, by raw page views.</p>
        <ol class="top10-list">${items}</ol>
      </section>`;
  }

  // Obscure entry of the day — mirrors the homepage's rich box.
  // Extract/thumbnail come from the cache built up in featured-entries.json.
  let obscureSection = "";
  if (obscureEntry) {
    const thumbHtml = obscureEntry.thumbnail
      ? `<a href="${escapeHtml(obscureEntry.url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(obscureEntry.thumbnail)}" alt="" class="v2-featured-img"></a>`
      : "";
    const extractText = obscureEntry.extract
      ? `<div class="v2-featured-text">${escapeHtml(obscureEntry.extract)} <a href="${escapeHtml(obscureEntry.url)}" target="_blank" rel="noopener noreferrer" class="v2-featured-readmore">Continue reading</a></div>`
      : "";
    obscureSection = `
      <div class="v2-featured-box">
        <div class="v2-featured-content">
          <span class="v2-featured-label">OBSCURE WIKIPEDIA ENTRY OF THE DAY</span>
          <a href="${escapeHtml(obscureEntry.url)}" target="_blank" rel="noopener noreferrer" class="v2-featured-title">${escapeHtml(obscureEntry.title)}</a>
          ${extractText}
        </div>
        ${thumbHtml}
      </div>`;
  }

  // Prev/next nav
  const prevLink = prevArticle
    ? `<a href="../${dayDirName(prevArticle)}/" class="day-nav-prev" rel="prev">← ${escapeHtml(formatDateShort(prevArticle.date))}: ${escapeHtml(prevArticle.title.replace(/_/g, " "))}</a>`
    : `<span class="day-nav-prev day-nav-disabled"></span>`;
  const nextLink = nextArticle
    ? `<a href="../${dayDirName(nextArticle)}/" class="day-nav-next" rel="next">${escapeHtml(formatDateShort(nextArticle.date))}: ${escapeHtml(nextArticle.title.replace(/_/g, " "))} →</a>`
    : `<span class="day-nav-next day-nav-disabled"></span>`;

  // JSON-LD: NewsArticle for the page + ItemList for top 10
  const newsArticleLd = jsonLd({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    "headline": pageTitle,
    "datePublished": article.date,
    "dateModified": article.date,
    "image": article.thumbnail ? [article.thumbnail] : undefined,
    "description": metaDescription,
    "url": canonicalUrl,
    "mainEntityOfPage": canonicalUrl,
    "publisher": { "@type": "Organization", "name": "WikiPop", "url": `${BASE_URL}/` },
    "about": { "@type": "Thing", "name": displayTitle, "sameAs": article.url },
    "interactionStatistic": {
      "@type": "InteractionCounter",
      "interactionType": "https://schema.org/ReadAction",
      "userInteractionCount": article.views
    }
  });
  const itemListLd = top10.length > 0 ? jsonLd({
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": `Top ${top10.length} Wikipedia articles on ${formattedDate}`,
    "url": canonicalUrl,
    "numberOfItems": top10.length,
    "itemListElement": top10.map((t) => ({
      "@type": "ListItem",
      "url": t.url,
      "name": t.title.replace(/_/g, " ")
    }))
  }) : "";
  const dayJsonLd = `${newsArticleLd}\n${itemListLd}`;

  return template
    .replace(/\{\{BASE_URL\}\}/g, () => BASE_URL)
    .replace(/\{\{CANONICAL_URL\}\}/g, () => canonicalUrl)
    .replace(/\{\{PAGE_TITLE\}\}/g, () => escapeHtml(pageTitle))
    .replace(/\{\{META_DESCRIPTION\}\}/g, () => escapeHtml(metaDescription))
    .replace(/\{\{SIGNUP_CSS\}\}/g, () => SIGNUP_CSS)
    .replace(/\{\{SIGNUP\}\}/g, () => signupHtml("day"))
    .replace(/\{\{SIGNUP_BOTTOM\}\}/g, () => signupHtml("day-bottom", { compact: true }))
    .replace(/\{\{SIGNUP_SCRIPT\}\}/g, () => SIGNUP_SCRIPT)
    .replace(/\{\{MONTH_LINK\}\}/g, () => `<a href="../../${monthUrlPath(article.date)}" class="archive-back">More from ${escapeHtml(monthLabel(article.date))} →</a>`)
    .replace(/\{\{OG_IMAGE\}\}/g, () => ogImage)
    .replace(/\{\{DATE_FORMATTED\}\}/g, () => escapeHtml(speechDate))
    .replace(/\{\{HERO_SECTION\}\}/g, () => heroSection)
    .replace(/\{\{TOP10_SECTION\}\}/g, () => top10Section)
    .replace(/\{\{OBSCURE_SECTION\}\}/g, () => obscureSection)
    .replace(/\{\{PREV_LINK\}\}/g, () => prevLink)
    .replace(/\{\{NEXT_LINK\}\}/g, () => nextLink)
    .replace(/\{\{DAY_JSONLD\}\}/g, () => dayJsonLd)
    .replace(/\{\{CURRENT_YEAR\}\}/g, new Date().getUTCFullYear().toString());
}

function formatViewsShort(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

// Which obscure entry a day's page shows. Each day remembers the entry that
// ran with it on the homepage and in the email (article.obscure, set by
// pinObscureEntry). Days without one (backfilled later, or from before the
// feature existed) fall back to projecting by date from the newest day, which
// lines up with the entry the homepage is showing right now.
function epochDays(dateStr) {
  return Math.floor(new Date(dateStr + "T00:00:00Z").getTime() / 86400000);
}
function obscureIndexer(articles, entries, state) {
  const N = entries.length;
  const byUrl = new Map(entries.map((e, i) => [e.url, i]));
  const newest = articles.reduce((m, a) => (a.date > m ? a.date : m), "");
  const anchorIndex = (state.index || 0) % N;
  return (a) => {
    if (a.obscure && byUrl.has(a.obscure)) return byUrl.get(a.obscure);
    const delta = epochDays(a.date) - epochDays(newest);
    return ((anchorIndex + delta) % N + N) % N;
  };
}

// Remember which obscure entry ran alongside the newest day, so its page keeps
// showing that one even after the index moves on or misses a day.
function pinObscureEntry(articles) {
  if (!fs.existsSync(FEATURED_FILE) || !fs.existsSync(FEATURED_INDEX_FILE)) return false;
  const newest = articles[articles.length - 1];
  if (!newest || newest.obscure) return false;
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  const state = JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"));
  newest.obscure = entries[(state.index || 0) % entries.length].url;
  return true;
}

// Fetch + cache extract/description/thumbnail for any obscure entries
// referenced by per-day pages that don't already have them. Saves to
// featured-entries.json so subsequent builds don't refetch.
async function ensureObscureSummaries(articles) {
  if (!fs.existsSync(FEATURED_FILE) || !fs.existsSync(FEATURED_INDEX_FILE)) return;
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  const state = JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"));
  const obscureIndexFor = obscureIndexer(articles, entries, state);

  // Determine which entry indices are referenced by any per-day page
  const neededIdx = new Set();
  for (const a of articles) {
    const idx = obscureIndexFor(a);
    const e = entries[idx];
    // Also revisit cached entries that have no image yet (older cache rows
    // predate the first-image fallback).
    if (!e.extract || (!e.thumbnail && !e.imageChecked)) neededIdx.add(idx);
  }
  if (neededIdx.size === 0) return;

  console.log(`Fetching ${neededIdx.size} obscure entry summaries (cached to featured-entries.json)...`);
  let fetched = 0, failed = 0, processed = 0;
  for (const idx of neededIdx) {
    const e = entries[idx];
    const wikiTitle = decodeURIComponent(e.url.replace("https://en.wikipedia.org/wiki/", ""));
    if (e.extract && !e.thumbnail) {
      // Summary already cached; only look for a fallback image.
      e.thumbnail = await thumbnailFor(wikiTitle, null);
      e.imageChecked = true;
      processed++;
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    let summary = null;
    let lastErr = null;
    // Retry up to 4 times with backoff. Long backoff on 429 (rate limit).
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        summary = await fetchArticleSummary(wikiTitle);
        break;
      } catch (err) {
        lastErr = err;
        const is429 = /HTTP 429/.test(err.message || "");
        await new Promise((r) => setTimeout(r, is429 ? 30000 : 1000 * attempt));
      }
    }
    if (summary) {
      e.extract = summary.extract || "";
      e.description = summary.description || "";
      e.thumbnail = await thumbnailFor(wikiTitle, summary);
      e.imageChecked = true;
      fetched++;
    } else {
      // Don't write `extract: ""` so future runs retry
      console.log(`  failed: ${e.title} (${lastErr?.message || "unknown"})`);
      failed++;
    }
    processed++;
    if (processed % 25 === 0) {
      console.log(`  ...processed ${processed}/${neededIdx.size} (${fetched} ok, ${failed} failed)`);
      fs.writeFileSync(FEATURED_FILE, JSON.stringify(entries, null, 2) + "\n");
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  fs.writeFileSync(FEATURED_FILE, JSON.stringify(entries, null, 2) + "\n");
  console.log(`Done. Cached ${fetched} new obscure entry summaries (${failed} failed).`);
}

// The obscure entry uses the same image everywhere: when an entry has an
// image chosen for social in data/obscure-slides.json, the site and email
// use it too instead of Wikipedia's default.
const OBSCURE_SLIDES_FILE = path.join(__dirname, "..", "data", "obscure-slides.json");
async function applySocialImages() {
  if (!fs.existsSync(OBSCURE_SLIDES_FILE) || !fs.existsSync(FEATURED_FILE)) return;
  const curated = JSON.parse(fs.readFileSync(OBSCURE_SLIDES_FILE, "utf-8"));
  const entries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  let changed = 0;
  for (const e of entries) {
    const img = curated[e.title] && curated[e.title].image;
    if (!img || !img.file) continue;
    const file = "File:" + img.file.replace(/^File:/, "");
    // Already pointing at this file's direct image address.
    if (e.socialImage === file && e.thumbnail && e.thumbnail.includes("wikimedia.org")) continue;
    // Browsers won't load Wikipedia's Special:FilePath redirect as an <img>,
    // so look up the direct thumbnail address once and keep it.
    try {
      const api = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url&iiurlwidth=640&titles=${encodeURIComponent(file)}`;
      const data = await httpGet(api);
      const page = Object.values((data.query && data.query.pages) || {})[0];
      const info = page && page.imageinfo && page.imageinfo[0];
      const url = info && (info.thumburl || info.url);
      if (!url) throw new Error("no image info");
      e.thumbnail = url;
      e.socialImage = file;
      e.imageChecked = true;
      changed++;
    } catch (err) {
      console.log(`  Couldn't look up the social image for ${e.title} (${err.message}); keeping its old image.`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (changed) {
    fs.writeFileSync(FEATURED_FILE, JSON.stringify(entries, null, 2) + "\n");
    console.log(`Using the social image for ${changed} obscure entr${changed === 1 ? "y" : "ies"}.`);
  }
}

function buildDayPages(articles) {
  if (!fs.existsSync(DAY_TEMPLATE_FILE)) {
    console.log("No template-day.html found; skipping per-day page generation.");
    return 0;
  }
  if (!fs.existsSync(DAY_DIR)) fs.mkdirSync(DAY_DIR, { recursive: true });

  // Load featured entries and work out which one goes with each day
  let featuredEntries = [];
  let state = { index: 0 };
  if (fs.existsSync(FEATURED_FILE)) {
    featuredEntries = JSON.parse(fs.readFileSync(FEATURED_FILE, "utf-8"));
  }
  if (fs.existsSync(FEATURED_INDEX_FILE)) {
    state = JSON.parse(fs.readFileSync(FEATURED_INDEX_FILE, "utf-8"));
  }
  const obscureIndexFor = featuredEntries.length ? obscureIndexer(articles, featuredEntries, state) : null;

  const why = loadWhy();

  // Sort ascending so prev/next nav is by chronological order
  const sorted = [...articles].sort((a, b) => a.date.localeCompare(b.date));
  const picksByTitle = new Map();
  for (const a of sorted) {
    if (!picksByTitle.has(a.title)) picksByTitle.set(a.title, []);
    picksByTitle.get(a.title).push(a);
  }
  let written = 0;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;
    const next = i < sorted.length - 1 ? sorted[i + 1] : null;
    const obscure = obscureIndexFor ? featuredEntries[obscureIndexFor(a)] : null;
    const dir = path.join(DAY_DIR, dayDirName(a));
    const file = path.join(dir, "index.html");
    const html = buildDayPage(a, prev, next, obscure, whyFor(why, a), picksByTitle);
    // Only write if changed (keeps git diffs small)
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, "utf-8");
      if (existing === html) continue;
    } else {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(file, html);
    written++;
  }
  return written;
}

// =====================================================================
// Month and year pages
// =====================================================================

const MONTHLY_FILE = path.join(__dirname, "..", "data", "monthly-top.json");
const ROUNDUP_TEMPLATE_FILE = path.join(__dirname, "..", "template-roundup.html");
const MONTH_DIR = path.join(__dirname, "..", "month");
const YEAR_DIR = path.join(__dirname, "..", "year");
const MONTHLY_KEEP = 300; // articles cached per month; plenty to add up a year's top 25
// Pages that get almost no phone traffic are bots or automated tools (in
// December 2025, "Google_Chrome" had 7.7M views and 0.4% from phones), so
// the monthly and yearly rankings leave them out.
const MIN_MOBILE_SHARE = 0.25;

function loadMonthly() {
  if (!fs.existsSync(MONTHLY_FILE)) return { months: {}, descriptions: {} };
  return JSON.parse(fs.readFileSync(MONTHLY_FILE, "utf-8"));
}

function saveMonthly(monthly) {
  fs.writeFileSync(MONTHLY_FILE, JSON.stringify(monthly, null, 1) + "\n");
}

async function fetchMonthTop(key, access) {
  const [y, m] = key.split("-");
  const data = await httpGet(`https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/${access}/${y}/${m}/all-days`);
  return data.items[0].articles;
}

// Wikimedia publishes a month's ranking a day or two after it ends. Fetch and
// cache every finished month we have days for; finished months never change.
async function ensureMonthlyTop(articles, monthly) {
  const thisMonth = new Date().toISOString().slice(0, 7);
  const months = [...new Set(articles.map((a) => monthKey(a.date)))];
  let added = 0;
  for (const key of months) {
    // Months cached without phone data get another try until it shows up.
    if ((monthly.months[key] && !monthly.months[key].noPhoneData) || key >= thisMonth) continue;
    let all, web, app;
    try {
      all = await fetchWithRetry(() => fetchMonthTop(key, "all-access"), `${key} monthly`, 2);
    } catch (err) {
      console.log(`  ${key}: monthly ranking not available yet (${err.message})`);
      continue;
    }
    try {
      web = await fetchWithRetry(() => fetchMonthTop(key, "mobile-web"), `${key} mobile-web`, 2);
      app = await fetchWithRetry(() => fetchMonthTop(key, "mobile-app"), `${key} mobile-app`, 2);
    } catch (err) {
      // Wikimedia sometimes publishes the phone lists weeks late. After 10
      // days, rank the month anyway, leaving out pages flagged as bots in
      // two or more other months.
      const monthEnd = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7), 1));
      if (monthly.months[key] || Date.now() - monthEnd.getTime() < 10 * 86400000) {
        console.log(`  ${key}: phone lists not available yet (${err.message})`);
        continue;
      }
      const repeat = repeatAutomated(monthly);
      const top = all.filter((a) => !shouldSkip(a.article) && !repeat.has(a.article)).slice(0, MONTHLY_KEEP).map((a) => [a.article, a.views]);
      monthly.months[key] = { top, automated: [], noPhoneData: true };
      added++;
      console.log(`  ${key}: cached monthly ranking without phone data (${err.message})`);
      continue;
    }
    // Each list is a top 1,000, so a page missing from a phone list had at
    // most that list's lowest count. Only flag a page when even that upper
    // bound leaves it under MIN_MOBILE_SHARE.
    const webViews = new Map(web.map((a) => [a.article, a.views]));
    const appViews = new Map(app.map((a) => [a.article, a.views]));
    const webMin = Math.min(...web.map((a) => a.views));
    const appMin = Math.min(...app.map((a) => a.views));
    const top = [];
    const automated = [];
    for (const a of all) {
      if (shouldSkip(a.article)) continue;
      const mobileMax = (webViews.get(a.article) ?? webMin) + (appViews.get(a.article) ?? appMin);
      if (mobileMax / a.views < MIN_MOBILE_SHARE) {
        automated.push(a.article);
        continue;
      }
      if (top.length < MONTHLY_KEEP) top.push([a.article, a.views]);
    }
    monthly.months[key] = { top, automated };
    added++;
    console.log(`  ${key}: cached monthly ranking (${automated.length} automated pages left out)`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return added;
}

// Short descriptions ("American businesswoman (born 1984)") for ranked
// articles. Most come from the daily top 10s; the rest are fetched once and cached.
function knownDescriptions(articles, monthly) {
  const known = new Map(Object.entries(monthly.descriptions || {}));
  for (const a of articles) {
    if (a.description) known.set(a.title, a.description);
    for (const t of a.top10 || []) if (t.description) known.set(t.title, t.description);
  }
  return known;
}

async function ensureDescriptions(titles, articles, monthly) {
  const known = knownDescriptions(articles, monthly);
  monthly.descriptions = monthly.descriptions || {};
  let fetched = 0;
  for (const t of titles) {
    if (known.has(t) || t in monthly.descriptions) continue;
    try {
      const s = await fetchWithRetry(() => fetchArticleSummary(t), `summary ${t}`, 2);
      monthly.descriptions[t] = s.description || "";
      fetched++;
    } catch (err) {
      // Leave it out so the next build tries again.
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return fetched;
}

function wikiUrl(title) {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;
}

function formatViewsLong(n) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")} million`;
  return formatNumber(n);
}

// Year totals: each month's cached ranking added up. Months with no cached
// ranking (the current one) aren't counted.
function yearTotals(year, monthly) {
  const totals = new Map();
  const months = Object.keys(monthly.months).filter((k) => k.startsWith(year)).sort();
  for (const k of months) {
    for (const [title, views] of monthly.months[k].top) totals.set(title, (totals.get(title) || 0) + views);
  }
  return { months, ranked: [...totals.entries()].sort((a, b) => b[1] - a[1]) };
}

// Pages flagged as automated in two or more months: bots that keep coming
// back (e.g. "1989_Tiananmen_Square_protests_and_massacre").
function repeatAutomated(monthly) {
  const counts = new Map();
  for (const m of Object.values(monthly.months)) for (const t of m.automated || []) counts.set(t, (counts.get(t) || 0) + 1);
  return new Set([...counts].filter(([, n]) => n >= 2).map(([t]) => t));
}

// The biggest single days in a set of days: every top-10 entry, one per
// article (its best day). Pages flagged as automated that month, or in two
// or more months, are left out.
function biggestDays(days, monthly, limit) {
  const repeat = repeatAutomated(monthly);
  const best = new Map();
  for (const a of days) {
    const automated = new Set(monthly.months[monthKey(a.date)]?.automated || []);
    for (const t of a.top10 || []) {
      if (automated.has(t.title) || repeat.has(t.title)) continue;
      const prev = best.get(t.title);
      if (!prev || t.views > prev.views) best.set(t.title, { ...t, date: a.date, day: a });
    }
  }
  return [...best.values()].sort((x, y) => y.views - x.views).slice(0, limit);
}

function roundupRankItem({ rank, title, views, desc, url, tagHtml = "", whyHtml = "" }) {
  return `
        <li class="rank-item">
          <span class="rank-num">${rank}</span>
          <div>
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="rank-title">${escapeHtml(title.replace(/_/g, " "))}</a>${tagHtml}
            ${desc ? `<div class="rank-desc">${escapeHtml(desc)}</div>` : ""}
            ${whyHtml}
          </div>
          <span class="rank-views">${formatNumber(views)}</span>
        </li>`;
}

function firstWhyLine(why, a, max = 160) {
  const e = whyFor(why, a);
  return e ? `<div class="rank-why">${escapeHtml(trimAtWord(plainWhyText(e.bullets[0]), max))}</div>` : "";
}

function renderRoundup(fields) {
  const template = fs.readFileSync(ROUNDUP_TEMPLATE_FILE, "utf-8");
  const out = template
    .replace(/\{\{PAGE_TITLE\}\}/g, () => escapeHtml(fields.title))
    .replace(/\{\{META_DESCRIPTION\}\}/g, () => escapeHtml(fields.description))
    .replace(/\{\{CANONICAL_URL\}\}/g, () => fields.canonical)
    .replace(/\{\{OG_IMAGE\}\}/g, () => fields.ogImage || `${BASE_URL}/assets/og-default.png`)
    .replace("{{BUBBLE_LINE1}}", "What did everyone read")
    .replace("{{BUBBLE_LINE2}}", "on Wikipedia")
    .replace("{{BUBBLE_LINE3}}", () => fields.bubble)
    .replace("{{LABEL}}", () => fields.label)
    .replace("{{H1}}", () => escapeHtml(fields.h1))
    .replace("{{ANSWER}}", () => fields.answer)
    .replace("{{NOTE}}", () => fields.note ? `<p class="note">${fields.note}</p>` : "")
    .replace("{{SECTIONS}}", () => fields.sections)
    .replace("{{PAGER_LABEL}}", () => fields.pagerLabel)
    .replace("{{PAGER}}", () => fields.pager)
    .replace("{{JSONLD}}", () => fields.jsonLd)
    .replace("{{SIGNUP_CSS}}", () => SIGNUP_CSS)
    .replace("{{SIGNUP}}", () => signupHtml(fields.placement))
    .replace("{{SIGNUP_SCRIPT}}", () => SIGNUP_SCRIPT)
    .replace(/\{\{CURRENT_YEAR\}\}/g, new Date().getUTCFullYear().toString());
  return out.replace(/\{\{ROOT\}\}/g, "../../");
}

function breadcrumbLd(items) {
  return jsonLd({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": items.map(([name, url], i) => ({ "@type": "ListItem", "position": i + 1, "name": name, "item": url })),
  });
}

function buildMonthPage(key, days, allKeys, monthly, why, known) {
  const label = monthLabel(key);
  const year = key.slice(0, 4);
  const entry = monthly.months[key];
  const canonical = `${BASE_URL}/${monthUrlPath(key)}`;
  const descOf = (title) => known.get(title) || "";
  const top25 = entry ? entry.top.slice(0, 25) : [];
  // Without a monthly ranking yet, the biggest days are the whole page.
  const spikes = biggestDays(days, monthly, top25.length ? 5 : 10);
  const name = (t) => t.replace(/_/g, " ");

  let answer, description, note = "";
  if (top25.length >= 3) {
    const [[t1, v1], [t2, v2], [t3, v3]] = top25;
    answer = `<strong>The most-viewed article on Wikipedia in ${escapeHtml(label)} was ${escapeHtml(name(t1))}, with ${formatViewsLong(v1)} views.</strong> ${escapeHtml(name(t2))} (${formatViewsLong(v2)}) and ${escapeHtml(name(t3))} (${formatViewsLong(v3)}) came next.`;
    description = `${name(t1)} led Wikipedia in ${label} with ${formatViewsLong(v1)} views, ahead of ${name(t2)} and ${name(t3)}. See the top 25 and the month's biggest single days.`;
    note = entry.noPhoneData
      ? "Totals for the whole month from Wikimedia's pageview data. Wikimedia hasn't published this month's phone-only numbers yet, so the bot filter leaves out pages flagged as automated in two or more other months. The Main Page and search pages are left out too."
      : "Totals for the whole month from Wikimedia's pageview data. The Main Page, search pages and pages whose views look automated (almost none from phones) are left out.";
  } else {
    // No monthly ranking yet: either the month is still going, or it ended
    // and Wikimedia hasn't published every list we need.
    const s = spikes[0];
    const ongoing = key >= new Date().toISOString().slice(0, 7);
    const biggest = s ? ` ${escapeHtml(name(s.title))} had the biggest single day, with ${formatNumber(s.views)} views on ${escapeHtml(formatDate(s.date))}.` : "";
    answer = ongoing
      ? `<strong>${escapeHtml(label)} isn't over yet.</strong>${biggest ? ` So far,${biggest}` : ""} Wikimedia publishes the full monthly ranking a few days after the month ends, and the top 25 appears here then.`
      : `<strong>Wikimedia hasn't published ${escapeHtml(label)}'s full ranking yet.</strong>${biggest} The month's top 25 appears here as soon as the numbers are out.`;
    description = `What everyone read on Wikipedia in ${label}: the biggest single days${ongoing ? " so far" : ""} and why they spiked. The month's top 25 follows once Wikimedia publishes it.`;
  }

  let sections = "";
  if (top25.length) {
    sections += `
    <section class="panel">
      <h2>The top 25 of ${escapeHtml(label)}</h2>
      <p class="section-sub">Total views for the month.</p>
      <ol class="rank-list">${top25.map(([t, v], i) => roundupRankItem({ rank: `#${i + 1}`, title: t, views: v, desc: descOf(t), url: wikiUrl(t) })).join("")}
      </ol>
    </section>`;
  }
  if (spikes.length) {
    sections += `
    <section class="panel">
      <h2>Biggest single days</h2>
      <p class="section-sub">The most views any one article got in a single day this month.</p>
      <ol class="rank-list">${spikes.map((s, i) => roundupRankItem({
        rank: `#${i + 1}`, title: s.title, views: s.views, desc: `${formatDate(s.date)}${descOf(s.title) ? ` · ${descOf(s.title)}` : ""}`, url: s.url || wikiUrl(s.title),
        tagHtml: ` <a href="../../${dayUrlPath(s.day)}" class="pick-tag">See that day</a>`,
        whyHtml: s.day.title === s.title ? firstWhyLine(why, s.day) : "",
      })).join("")}
      </ol>
    </section>`;
  }

  // A new month whose first days have no top 10 yet still gets a body.
  if (!sections) {
    sections = `
    <section class="panel">
      <p class="section-sub">${escapeHtml(label)} has only just started. Check back tomorrow.</p>
    </section>`;
  }

  const idx = allKeys.indexOf(key);
  const prev = idx > 0 ? allKeys[idx - 1] : null;
  const next = idx < allKeys.length - 1 ? allKeys[idx + 1] : null;
  const pager = `
      ${prev ? `<a href="../${prev}/" rel="prev">← ${escapeHtml(monthLabel(prev))}</a>` : `<span class="off">←</span>`}
      <a href="../../${yearUrlPath(year)}" class="mid">All of ${year}</a>
      ${next ? `<a href="../${next}/" rel="next">${escapeHtml(monthLabel(next))} →</a>` : `<span class="off">→</span>`}`;

  const listLd = top25.length
    ? jsonLd({
      "@context": "https://schema.org",
      "@type": "ItemList",
      "name": `Most-viewed Wikipedia articles of ${label}`,
      "url": canonical,
      "numberOfItems": top25.length,
      "itemListElement": top25.map(([t], i) => ({ "@type": "ListItem", "position": i + 1, "name": name(t), "url": wikiUrl(t) })),
    })
    : "";
  const ogPick = [...days].filter((a) => a.thumbnail).sort((x, y) => y.views - x.views)[0];

  return renderRoundup({
    title: `Most-viewed Wikipedia articles of ${label}${top25.length || key < new Date().toISOString().slice(0, 7) ? "" : " (so far)"} · WikiPop`,
    description,
    canonical,
    ogImage: ogPick ? ogPick.thumbnail : null,
    bubble: `in <em>${escapeHtml(label)}</em>?`,
    label: "Monthly roundup",
    h1: `Most-viewed Wikipedia articles of ${label}`,
    answer,
    note,
    sections,
    pagerLabel: "Browse months",
    pager,
    jsonLd: [listLd, breadcrumbLd([["WikiPop", `${BASE_URL}/`], [year, `${BASE_URL}/${yearUrlPath(year)}`], [label, canonical]])].filter(Boolean).join("\n  "),
    placement: "month",
  });
}

function buildYearPage(year, days, years, monthKeysWithDays, monthly, why, known) {
  const canonical = `${BASE_URL}/${yearUrlPath(year)}`;
  const { months, ranked } = yearTotals(year, monthly);
  const top25 = ranked.slice(0, 25);
  const complete = months.length === 12;
  const name = (t) => t.replace(/_/g, " ");
  const descOf = (title) => known.get(title) || "";
  const lastFull = months.length ? monthLabel(months[months.length - 1]) : null;

  let answer, description;
  if (top25.length >= 3) {
    const [[t1, v1], [t2], [t3]] = top25;
    answer = complete
      ? `<strong>The most-viewed article on Wikipedia in ${year} was ${escapeHtml(name(t1))}, with about ${formatViewsLong(v1)} views.</strong> ${escapeHtml(name(t2))} and ${escapeHtml(name(t3))} rounded out the top three.`
      : `<strong>Through ${escapeHtml(lastFull)}, the most-viewed article on Wikipedia in ${year} is ${escapeHtml(name(t1))}, with about ${formatViewsLong(v1)} views.</strong> ${escapeHtml(name(t2))} and ${escapeHtml(name(t3))} are next. The ranking updates as each month's numbers come in.`;
    description = complete
      ? `${name(t1)} was Wikipedia's most-viewed article of ${year}. See the top 25, the biggest single-day spikes and why they happened, month by month.`
      : `${name(t1)} leads Wikipedia's most-viewed articles of ${year} so far. See the top 25, the biggest single-day spikes and why they happened, month by month.`;
  } else {
    answer = `<strong>No monthly rankings for ${year} are in yet.</strong> The yearly ranking appears once the first month's numbers are published.`;
    description = `The most-viewed Wikipedia articles of ${year}, month by month.`;
  }
  const note = months.length
    ? `Estimated by adding up Wikimedia's monthly rankings${complete ? "" : ` through ${escapeHtml(lastFull)}`}. The Main Page, search pages and pages whose views look automated (almost none from phones) are left out.`
    : "";

  const yearDays = days.filter((a) => a.date.startsWith(year));
  const spikes = biggestDays(yearDays, monthly, 10);
  let sections = "";
  if (top25.length) {
    sections += `
    <section class="panel">
      <h2>The top 25 of ${year}${complete ? "" : " so far"}</h2>
      <p class="section-sub">Total views across ${complete ? "the year" : `${months.length} month${months.length === 1 ? "" : "s"}`}.</p>
      <ol class="rank-list">${top25.map(([t, v], i) => roundupRankItem({ rank: `#${i + 1}`, title: t, views: v, desc: descOf(t), url: wikiUrl(t) })).join("")}
      </ol>
    </section>`;
  }
  if (spikes.length) {
    sections += `
    <section class="panel">
      <h2>The biggest single days of ${year}</h2>
      <p class="section-sub">The most views any one article got in a single day, and why when we know.</p>
      <ol class="rank-list">${spikes.map((s, i) => roundupRankItem({
        rank: `#${i + 1}`, title: s.title, views: s.views, desc: `${formatDate(s.date)}${descOf(s.title) ? ` · ${descOf(s.title)}` : ""}`, url: s.url || wikiUrl(s.title),
        tagHtml: ` <a href="../../${dayUrlPath(s.day)}" class="pick-tag">See that day</a>`,
        whyHtml: s.day.title === s.title ? firstWhyLine(why, s.day) : "",
      })).join("")}
      </ol>
    </section>`;
  }
  const yearMonthKeys = monthKeysWithDays.filter((k) => k.startsWith(year));
  sections += `
    <section class="panel">
      <h2>Month by month</h2>
      <p class="section-sub">Each month's most-viewed article. Open a month for its top 25 and biggest single days.</p>
      <div class="month-grid">${yearMonthKeys.map((k) => {
        const m = monthly.months[k];
        const lead = m && m.top[0];
        const monthDays = days.filter((a) => monthKey(a.date) === k);
        const s = lead ? null : biggestDays(monthDays, monthly, 1)[0];
        const status = k >= new Date().toISOString().slice(0, 7) ? "In progress" : "Ranking coming soon";
        const inner = lead
          ? `<span class="t">${escapeHtml(name(lead[0]))}</span><span class="v">${formatViewsLong(lead[1])} views</span>`
          : `<span class="t">${s ? escapeHtml(name(s.title)) : status}</span><span class="v">${s ? `${status} · top day ${formatViewsShort(s.views)}` : ""}</span>`;
        return `
        <a class="month-card" href="../../${monthUrlPath(k)}"><span class="m">${escapeHtml(monthLabel(k).split(" ")[0])}</span>${inner}</a>`;
      }).join("")}
      </div>
    </section>`;

  const idx = years.indexOf(year);
  const prev = idx > 0 ? years[idx - 1] : null;
  const next = idx < years.length - 1 ? years[idx + 1] : null;
  const pager = `
      ${prev ? `<a href="../${prev}/" rel="prev">← ${prev}</a>` : `<span class="off">←</span>`}
      <a href="../../archive.html" class="mid">Every day</a>
      ${next ? `<a href="../${next}/" rel="next">${next} →</a>` : `<span class="off">→</span>`}`;

  const listLd = top25.length
    ? jsonLd({
      "@context": "https://schema.org",
      "@type": "ItemList",
      "name": `Most-viewed Wikipedia articles of ${year}`,
      "url": canonical,
      "numberOfItems": top25.length,
      "itemListElement": top25.map(([t], i) => ({ "@type": "ListItem", "position": i + 1, "name": name(t), "url": wikiUrl(t) })),
    })
    : "";
  const ogPick = [...yearDays].filter((a) => a.thumbnail).sort((x, y) => y.views - x.views)[0];

  return renderRoundup({
    title: `Most-viewed Wikipedia articles of ${year}${complete ? "" : " (so far)"} · WikiPop`,
    description,
    canonical,
    ogImage: ogPick ? ogPick.thumbnail : null,
    bubble: `in <em>${year}</em>${complete ? "" : " so far"}?`,
    label: complete ? "Year in review" : "Year so far",
    h1: `Most-viewed Wikipedia articles of ${year}`,
    answer,
    note,
    sections,
    pagerLabel: "Browse years",
    pager,
    jsonLd: [listLd, breadcrumbLd([["WikiPop", `${BASE_URL}/`], [year, canonical]])].filter(Boolean).join("\n  "),
    placement: "year",
  });
}

function writeIfChanged(file, html) {
  if (fs.existsSync(file) && fs.readFileSync(file, "utf-8") === html) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  return true;
}

async function buildRoundupPages(articles) {
  const monthly = loadMonthly();
  const added = await ensureMonthlyTop(articles, monthly);
  const why = loadWhy();
  const sorted = [...articles].sort((a, b) => a.date.localeCompare(b.date));
  const monthKeys = [...new Set(sorted.map((a) => monthKey(a.date)))];
  const years = [...new Set(sorted.map((a) => a.date.slice(0, 4)))];

  // Descriptions for every article a roundup lists.
  const titles = new Set();
  for (const k of monthKeys) for (const [t] of (monthly.months[k]?.top || []).slice(0, 25)) titles.add(t);
  for (const y of years) for (const [t] of yearTotals(y, monthly).ranked.slice(0, 25)) titles.add(t);
  const fetched = await ensureDescriptions([...titles], articles, monthly);
  if (added || fetched) saveMonthly(monthly);
  const known = knownDescriptions(articles, monthly);

  let written = 0;
  for (const k of monthKeys) {
    const days = sorted.filter((a) => monthKey(a.date) === k);
    if (writeIfChanged(path.join(MONTH_DIR, k, "index.html"), buildMonthPage(k, days, monthKeys, monthly, why, known))) written++;
  }
  for (const y of years) {
    if (writeIfChanged(path.join(YEAR_DIR, y, "index.html"), buildYearPage(y, sorted, years, monthKeys, monthly, why, known))) written++;
  }
  return { written, months: monthKeys, years };
}

// =====================================================================
// Sitemap
// =====================================================================

// lastmod only moves when a page's HTML actually changes. data/lastmod.json
// keeps a hash of each page as of its last change; scripts/indexnow.js
// submits the pages that changed today.
const LASTMOD_FILE = path.join(__dirname, "..", "data", "lastmod.json");

function buildSitemap(articles, roundups) {
  const today = new Date().toISOString().slice(0, 10);
  const prior = fs.existsSync(LASTMOD_FILE) ? JSON.parse(fs.readFileSync(LASTMOD_FILE, "utf-8")) : {};
  const next = {};
  const urls = [];
  const u = (urlPath) => {
    const file = path.join(__dirname, "..", urlPath.endsWith("/") || urlPath === "" ? path.join(urlPath, "index.html") : urlPath);
    if (!fs.existsSync(file)) return;
    const hash = crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
    const lastmod = prior[urlPath] && prior[urlPath].hash === hash ? prior[urlPath].lastmod : today;
    next[urlPath] = { hash, lastmod };
    urls.push(`  <url>\n    <loc>${BASE_URL}/${urlPath}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`);
  };

  u("");
  u("archive.html");
  u("explore.html");
  u("changelog.html");
  for (const y of roundups.years) u(yearUrlPath(y));
  for (const k of roundups.months) u(monthUrlPath(k));
  const sorted = [...articles].sort((a, b) => a.date.localeCompare(b.date));
  for (const a of sorted) u(dayUrlPath(a));

  fs.writeFileSync(LASTMOD_FILE, JSON.stringify(next, null, 1) + "\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

// =====================================================================
// llms-full.txt
// =====================================================================

function buildLlmsFullTxt(articles) {
  const sorted = [...articles].sort((a, b) => b.date.localeCompare(a.date));
  const lines = [];
  lines.push("# WikiPop — every day's top Wikipedia article and full top 10");
  lines.push("");
  lines.push(`Source: ${BASE_URL}/ (canonical URL)`);
  lines.push("Updated daily. Each section is one day. WikiPop's Pick is the curated entry; the rest of the top 10 is the raw Wikimedia data filtered for non-article pages.");
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const a of sorted) {
    const displayTitle = a.title.replace(/_/g, " ");
    lines.push(`## ${a.date} — WikiPop's Pick: ${displayTitle}`);
    lines.push("");
    if (a.description) lines.push(`Category: ${a.description}`);
    lines.push(`Views: ${formatNumber(a.views)}`);
    lines.push(`Wikipedia: ${a.url}`);
    lines.push(`On-site page: ${dayAbsoluteUrl(a)}`);
    lines.push("");
    if (a.extract) lines.push(a.extract);
    lines.push("");
    if (a.top10 && a.top10.length > 0) {
      lines.push(`### Full top 10 on ${a.date}`);
      for (const t of a.top10) {
        const name = t.title.replace(/_/g, " ");
        const desc = t.description ? `: ${t.description}` : "";
        lines.push(`- ${name} (${formatNumber(t.views)} views)${desc}`);
      }
      lines.push("");
    }
    lines.push("---");
    lines.push("");
  }
  return lines.join("\n");
}

function buildRss(articles) {
  const recent = [...articles].reverse().slice(0, 30);
  const now = new Date().toUTCString();

  let items = "";
  for (const a of recent) {
    const pubDate = new Date(a.date + "T06:00:00Z").toUTCString();
    items += `
    <item>
      <title>${escapeXml(a.title.replace(/_/g, " "))}</title>
      <link>${escapeXml(a.url)}</link>
      <description>${escapeXml(a.extract)}</description>
      <pubDate>${pubDate}</pubDate>
      <guid>${escapeXml(a.url)}#${a.date}</guid>
      ${a.description ? `<category>${escapeXml(a.description)}</category>` : ""}
    </item>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>WikiPop</title>
    <description>The most popular Wikipedia article, every day.</description>
    <link>${BASE_URL}/</link>
    <atom:link href="${BASE_URL}/feed.xml" rel="self" type="application/rss+xml"/>
    <docs>https://www.rssboard.org/rss-specification</docs>
    <image>
      <url>${BASE_URL}/assets/og-default.png</url>
      <title>WikiPop</title>
      <link>${BASE_URL}/</link>
    </image>
    <copyright>Public archive of Wikipedia pageview data. Article content from Wikipedia under CC BY-SA.</copyright>
    <lastBuildDate>${now}</lastBuildDate>
    <language>en-us</language>${items}
  </channel>
</rss>
`;
}

function escapeXml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Article titles linked from a page (main namespace only), e.g. the entries
// on a disambiguation page.
async function fetchLinkedTitles(title) {
  const titles = [];
  let cont = "";
  for (let i = 0; i < 5; i++) {
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=links&plnamespace=0&pllimit=max&redirects=1&titles=${encodeURIComponent(title)}${cont}`;
    const data = await httpGet(url);
    for (const l of data.query?.pages?.[0]?.links || []) titles.push(l.title.replace(/ /g, "_"));
    if (!data.continue?.plcontinue) break;
    cont = `&plcontinue=${encodeURIComponent(data.continue.plcontinue)}`;
  }
  return titles;
}

// When the top article is a disambiguation page ("Ying may refer to:"),
// feature the page it lists that was clearly trending the same day, e.g.
// "Saiyaara" → "Saiyaara (film)". Returns null if nothing stands out.
const DISAMBIGUATION_MIN_SHARE = 0.2; // linked page needs at least 20% of the disambiguation page's views
async function resolveDisambiguation(entry, topArticles, recentTitles) {
  let linked;
  try {
    linked = new Set(await fetchLinkedTitles(entry.article));
  } catch (err) {
    return null;
  }
  const best = topArticles.find((t) => linked.has(t.article) && !shouldSkip(t.article) && !recentTitles.has(t.article));
  if (!best || best.views < entry.views * DISAMBIGUATION_MIN_SHARE) return null;
  try {
    const summary = await fetchArticleSummary(best.article);
    if (summary.type === "disambiguation" || !summary.extract) return null;
    return { chosen: best, summary };
  } catch (err) {
    return null;
  }
}

// Pick the day's featured article: the most-viewed one that isn't a special
// page, wasn't featured in the last month, and has a real intro to show.
async function pickFeatured(topArticles, recentTitles) {
  for (const entry of topArticles) {
    if (shouldSkip(entry.article)) continue;
    if (recentTitles.has(entry.article)) continue;

    let summary;
    try {
      summary = await fetchArticleSummary(entry.article);
    } catch (err) {
      console.log(`  Skipping ${entry.article} due to summary fetch error: ${err.message}`);
      continue;
    }
    if (summary.type === "disambiguation") {
      const resolved = await resolveDisambiguation(entry, topArticles, recentTitles);
      if (resolved) {
        console.log(`  ${entry.article} is a disambiguation page; featuring ${resolved.chosen.article} instead.`);
        return resolved;
      }
      console.log(`  Skipping ${entry.article}: disambiguation page with no clear trending entry.`);
      continue;
    }
    if (!summary.extract) {
      console.log(`  Skipping ${entry.article}: no intro text.`);
      continue;
    }
    return { chosen: entry, summary };
  }
  return { chosen: null, summary: null };
}

// opts.hourlyFallback: if Wikimedia's daily list is missing, build the day from
// the hourly pageview files instead and mark it provisional. A provisional day
// is redone from the official list on a later run once that list exists.
async function processDate(date, articles, opts = {}) {
  const dateStr = date.toISOString().slice(0, 10);

  // Check if we already have an entry for this date
  const existing = articles.find((a) => a.date === dateStr);
  if (existing && !existing.provisional && !opts.redo) {
    console.log(`  ${dateStr}: already have an article, skipping.`);
    return false;
  }

  let topArticles;
  let provisional = null;
  try {
    topArticles = await fetchWithRetry(() => fetchTopArticles(date), `${dateStr} top`);
  } catch (err) {
    if (existing) {
      console.log(`  ${dateStr}: still provisional (official list not out yet: ${err.message}).`);
      return false;
    }
    if (!opts.hourlyFallback) {
      console.log(`  ${dateStr}: API error after retries (${err.message}), skipping.`);
      return false;
    }
    try {
      const hourly = await fetchTopFromHourly(dateStr, { log: (s) => console.log(s) });
      topArticles = hourly.articles;
      provisional = { source: "hourly", hours: hourly.hours };
      console.log(`  ${dateStr}: official list missing; using ${hourly.hours}/24 hourly files.`);
    } catch (hourlyErr) {
      console.log(`  ${dateStr}: official list missing and hourly fallback failed (${hourlyErr.message}), skipping.`);
      return false;
    }
  }

  // Leave out the day being replaced, or its own provisional pick would be
  // ruled out as a recent repeat.
  const recentTitles = getRecentTitles(articles.filter((a) => a !== existing), LOOKBACK_DAYS, date);
  // Titles passed over for this day (e.g. no known reason it was trending).
  const skipped = [...new Set([...((existing && existing.skipped) || []), ...(opts.exclude || [])])];
  for (const t of skipped) recentTitles.add(t);
  // A hand-chosen pick overrides the usual order.
  if (opts.pick) recentTitles.delete(opts.pick);
  const pool = opts.pick ? topArticles.filter((a) => a.article === opts.pick) : topArticles;

  const { chosen, summary } = await pickFeatured(pool, recentTitles);

  if (!chosen) {
    console.log(`  ${dateStr}: no qualifying article found.`);
    return false;
  }

  // Also capture the day's REAL top 10 (skip-filter only, no 30-day dedup).
  // The dedup is for "what's the WikiPop pick"; per-day pages should reflect
  // what was actually most-viewed.
  const top10 = await fetchTop10Summaries(topArticles);

  const newEntry = {
    date: dateStr,
    title: chosen.article,
    views: chosen.views,
    rank: chosen.rank,
    type: summary.type || "standard",
    extract: summary.extract || "",
    description: summary.description || "",
    thumbnail: summary.thumbnail ? summary.thumbnail.source : null,
    url: summary.content_urls ? summary.content_urls.desktop.page : `https://en.wikipedia.org/wiki/${chosen.article}`,
    top10,
  };
  if (provisional) newEntry.provisional = provisional;
  if (skipped.length) newEntry.skipped = skipped;

  if (existing) {
    // Official numbers replace a provisional day. Keep the obscure entry that
    // was already pinned to it so the obscure queue doesn't move again.
    if (existing.obscure) newEntry.obscure = existing.obscure;
    articles.splice(articles.indexOf(existing), 1, newEntry);
    console.log(existing.provisional && !opts.redo
      ? `  ${dateStr}: replaced provisional day with official numbers.`
      : `  ${dateStr}: replaced "${existing.title}" with a new pick.`);
  } else {
    articles.push(newEntry);
  }
  console.log(`  ${dateStr}: "${chosen.article}" — ${formatNumber(chosen.views)} views (+ ${top10.length} in top10)${provisional ? ` [provisional: ${provisional.hours}/24 hours]` : ""}`);
  return true;
}

// Given an array of top-N raw Wikimedia articles, filter via shouldSkip,
// take the first TOP_N, and fetch description-only summaries for each.
async function fetchTop10Summaries(topArticles) {
  const filtered = topArticles.filter((e) => !shouldSkip(e.article)).slice(0, TOP_N);
  const out = [];
  for (const entry of filtered) {
    let description = "";
    let url = `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.article)}`;
    try {
      const s = await fetchWithRetry(() => fetchArticleSummary(entry.article), `summary ${entry.article}`, 3);
      description = s.description || "";
      if (s.content_urls && s.content_urls.desktop && s.content_urls.desktop.page) {
        url = s.content_urls.desktop.page;
      }
    } catch (err) {
      // Leave description empty if summary fetch fails after retries.
    }
    out.push({
      rank: entry.rank,
      title: entry.article,
      views: entry.views,
      description,
      url,
    });
    // Be polite to the Wikimedia API
    await new Promise((r) => setTimeout(r, 400));
  }
  return out;
}

// Retry wrapper with exponential backoff. Long pause on 429 (rate limited).
async function fetchWithRetry(fn, label, maxAttempts = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const is429 = /HTTP 429/.test(err.message || "");
      const delay = is429 ? 60000 : 2000 * attempt;
      if (attempt < maxAttempts) {
        console.log(`  ${label}: ${err.message}, retrying in ${delay/1000}s (attempt ${attempt}/${maxAttempts})`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

// Backfill: for entries missing top10, re-fetch and populate.
// Saves periodically so progress isn't lost on interruption.
async function rebuildTop10(articles) {
  console.log("Backfilling top10 for entries that don't have it...");
  let count = 0, processed = 0;
  for (const a of articles) {
    if (a.top10 && a.top10.length > 0) continue;
    const date = new Date(a.date + "T00:00:00Z");
    let topArticles;
    try {
      topArticles = await fetchWithRetry(() => fetchTopArticles(date), a.date + " top");
    } catch (err) {
      console.log(`  ${a.date}: skipped after retries (${err.message})`);
      continue;
    }
    a.top10 = await fetchTop10Summaries(topArticles);
    count++;
    processed++;
    console.log(`  ${a.date}: filled top10 (${a.top10.length} entries)`);
    if (processed % 20 === 0) {
      saveArticles(articles);
      console.log(`  --- saved progress (${count} done) ---`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  saveArticles(articles);
  console.log(`Backfilled ${count} entries.`);
}

async function main() {
  const articles = loadArticles();
  let changed = false;

  // One-shot backfill: fill top10 for any historical entries that don't have it.
  if (process.argv.includes("--rebuild-top10")) {
    await rebuildTop10(articles);
    saveArticles(articles);
    changed = true;
  }

  // Manual only for now: build a missing day from Wikimedia's hourly files.
  const hourlyFallback = process.argv.includes("--hourly-fallback");

  const backfillDays = process.argv.includes("--backfill")
    ? parseInt(process.argv[process.argv.indexOf("--backfill") + 1] || "30", 10)
    : 1;

  // Fill specific missed dates, e.g. --dates 2026-08-14,2025-10-05.
  // Implies --no-daily so the featured index isn't advanced.
  const datesArg = process.argv.includes("--dates")
    ? (process.argv[process.argv.indexOf("--dates") + 1] || "").split(",").filter(Boolean)
    : [];
  for (const d of datesArg) {
    console.log(`Fetching ${d}...`);
    if (await processDate(new Date(d + "T00:00:00Z"), articles, { hourlyFallback })) changed = true;
    await new Promise((r) => setTimeout(r, 500));
  }

  // Redo one day with a hand-chosen pick: --redo 2026-11-08 --pick Godzilla_Minus_Zero
  // (without --pick it takes the next pick in line). Keeps the day's obscure entry.
  const redoDate = process.argv.includes("--redo") ? process.argv[process.argv.indexOf("--redo") + 1] : null;
  const pickArg = process.argv.includes("--pick") ? process.argv[process.argv.indexOf("--pick") + 1] : null;
  if (redoDate) {
    const cur = articles.find((a) => a.date === redoDate);
    const exclude = pickArg || !cur ? [] : [cur.title];
    console.log(`Redoing ${redoDate}${pickArg ? ` with ${pickArg}` : ""}...`);
    if (await processDate(new Date(redoDate + "T00:00:00Z"), articles, { redo: true, pick: pickArg, exclude })) changed = true;
  }

  // Skip a pick when the "why" step couldn't tell why it was trending: take the
  // next one in line instead. The daily workflow runs this after scripts/why.mjs
  // and repeats a few times. Exit code 3 means nothing needed changing.
  let repicked = false;
  if (process.argv.includes("--repick-if-no-why")) {
    const newest = articles[articles.length - 1];
    const why = loadWhy();
    const w = newest && why[newest.date];
    if (newest && w && w.title === newest.title && !w.show) {
      console.log(`${newest.date}: no known reason "${newest.title}" was trending; taking the next pick.`);
      if (await processDate(new Date(newest.date + "T00:00:00Z"), articles, { redo: true, exclude: [newest.title] })) {
        changed = true;
        repicked = true;
      }
    } else {
      console.log("Newest pick has a known reason (or no why yet); keeping it.");
    }
  }

  // Skip the daily fetch in pure --rebuild-top10 mode if no other flags given
  const skipDaily = process.argv.includes("--no-daily") || datesArg.length > 0 || !!redoDate || process.argv.includes("--repick-if-no-why");

  if (!skipDaily) {
    // A day goes up at midnight Eastern, never the evening before, even when
    // Wikipedia's numbers are out early. (A day's data date + 1 is its day on the site.)
    const easternToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    for (let i = backfillDays; i >= 1; i--) {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() - i);
      if (date.toISOString().slice(0, 10) >= easternToday) {
        console.log(`${date.toISOString().slice(0, 10)}: waits until midnight Eastern.`);
        continue;
      }
      console.log(`Fetching ${date.toISOString().slice(0, 10)}...`);

      const added = await processDate(date, articles, { hourlyFallback });
      if (added) changed = true;

      // Small delay between API calls to be polite
      if (i > 1) await new Promise((r) => setTimeout(r, 500));
    }
  }

  // Sort by date
  articles.sort((a, b) => a.date.localeCompare(b.date));

  // Move to the next obscure entry only when a new day has arrived (a newest
  // day with no entry yet), then pin it to that day.
  const newest = articles[articles.length - 1];
  if (changed && !skipDaily && newest && !newest.obscure && advanceFeaturedIndex(newest.date)) {
    console.log("Advanced featured entry index.");
  }
  if (pinObscureEntry(articles)) changed = true;
  if (changed) saveArticles(articles);

  await applySocialImages();

  console.log("Building HTML...");
  fs.writeFileSync(OUTPUT_FILE, await buildHtml(articles));
  fs.writeFileSync(ARCHIVE_FILE, buildArchivePage(articles));
  fs.writeFileSync(CHANGELOG_FILE, buildChangelogPage());
  fs.writeFileSync(RSS_FILE, buildRss(articles));
  fs.writeFileSync(FEATURED_PAGE_FILE, buildFeaturedPage());

  await ensureObscureSummaries(articles);
  await applySocialImages(); // summaries may have reset a thumbnail

  const dayCount = buildDayPages(articles);
  console.log(`Wrote/updated ${dayCount} per-day pages.`);

  const roundups = await buildRoundupPages(articles);
  console.log(`Wrote/updated ${roundups.written} month and year pages.`);

  fs.writeFileSync(SITEMAP_FILE, buildSitemap(articles, roundups));
  fs.writeFileSync(LLMS_FULL_FILE, buildLlmsFullTxt(articles));
  console.log("Wrote sitemap.xml and llms-full.txt.");

  console.log(`Done! ${articles.length} total articles.`);
  if (process.argv.includes("--repick-if-no-why") && !repicked) process.exitCode = 3;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { pickFeatured, fetchTopArticles, getRecentTitles, LOOKBACK_DAYS, dayAbsoluteUrl };
