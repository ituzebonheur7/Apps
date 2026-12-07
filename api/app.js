const SOURCE = "https://raw.githubusercontent.com/ituzebonheur7/Apps/refs/heads/main/apps.json";
const RAW_BASE = "https://raw.githubusercontent.com/ituzebonheur7/Apps/main/";
const HEADERS = { "User-Agent": "ituze-apps-backend", Accept: "*/*" };

function toVersionCode(version) {
  const parts = (version.match(/\d+/g) || []).slice(0, 3).map(Number);
  while (parts.length < 3) parts.push(0);
  return parts[0] * 1000000 + parts[1] * 1000 + parts[2];
}

function cleanVersion(tag) {
  const m = tag.match(/\d+(?:\.\d+)*/);
  return m ? m[0] : tag;
}

function pickApk(urls, pattern) {
  let list = urls;
  if (pattern) {
    const re = new RegExp(pattern, "i");
    const filtered = urls.filter((u) => re.test(decodeURIComponent(u.split("/").pop())));
    if (filtered.length) list = filtered;
  }
  return list.find((u) => !/debug/i.test(u)) || list[0];
}

async function viaHtml(owner, repo) {
  const base = `https://github.com/${owner}/${repo}`;
  const redirect = await fetch(`${base}/releases/latest`, { redirect: "manual", headers: HEADERS });
  const location = redirect.headers.get("location") || "";
  const match = location.match(/\/releases\/tag\/([^/?#]+)/);
  if (!match) throw new Error("no tag redirect");
  const tag = decodeURIComponent(match[1]);
  const page = await fetch(`${base}/releases/expanded_assets/${encodeURIComponent(tag)}`, { headers: HEADERS });
  if (!page.ok) throw new Error("assets page " + page.status);
  const html = await page.text();
  const urls = [...html.matchAll(/href="([^"]+\.apk)"/gi)].map((m) =>
    new URL(m[1].replace(/&amp;/g, "&"), "https://github.com").href
  );
  if (!urls.length) throw new Error("no apk found");
  return { tag, urls };
}

async function viaApi(owner, repo) {
  const headers = { ...HEADERS, Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, { headers });
  if (!res.ok) throw new Error("api " + res.status);
  const data = await res.json();
  const urls = data.assets.filter((a) => a.name.toLowerCase().endsWith(".apk")).map((a) => a.browser_download_url);
  if (!urls.length) throw new Error("no apk found");
  return { tag: data.tag_name, urls };
}

async function resolveGithub(entry) {
  const m = entry.github.match(/github\.com\/([^/]+)\/([^/]+)/);
  if (!m) throw new Error("bad github link");
  const owner = m[1];
  const repo = m[2];
  let release;
  try {
    release = await viaHtml(owner, repo);
  } catch {
    release = await viaApi(owner, repo);
  }
  const versionName = cleanVersion(release.tag);
  const { github, apkPattern, ...rest } = entry;
  return {
    ...rest,
    versionCode: toVersionCode(versionName),
    versionName,
    tag: release.tag,
    apk: pickApk(release.urls, apkPattern),
  };
}

function resolveLocal(entry) {
  if (!entry.apk || /^https?:\/\//i.test(entry.apk)) return entry;
  return { ...entry, apk: RAW_BASE + entry.apk };
}

export default async function handler(req, res) {
  try {
    const source = await fetch(SOURCE, { headers: HEADERS });
    if (!source.ok) throw new Error("source " + source.status);
    const { apps } = await source.json();
    const errors = [];
    const results = await Promise.all(
      apps.map(async (entry) => {
        if (!entry.github) return resolveLocal(entry);
        try {
          return await resolveGithub(entry);
        } catch (e) {
          errors.push({ package: entry.package, error: e.message });
          return null;
        }
      })
    );
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=3600");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(200).json({ apps: results.filter(Boolean), errors });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
