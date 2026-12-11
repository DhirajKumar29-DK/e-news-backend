/**
 * Multi-Source News Connectors & Normalizer (Bihar, India & World News Only)
 * Pulls live updates from Google News RSS (Hindi), PIB India, RBI, NDMA SACHET, and GDELT DOC 2.0,
 * respecting GDELT 5s rate limits and filtering out outdated/promotional noise.
 */

import crypto from 'crypto';
import { prisma } from '../../config/db.js';
import { validateItemFreshness, getIstDateString } from '../epaper/realtimeNews.service.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const JUNK_NOISE_REGEX =
  /(?:horoscope|rashifal|राशिफल|पंचांग|kundali|dream11|fantasy\s*team|satta\s*matka|amazon\s*sale|flipkart\s*sale|promo\s*code|coupon|discount\s*offer|live\s*tv|देखें\s*वीडियो|school\s*assembly|viral\s*video)/i;

export const RETIRED_SOURCE_SLUGS = [
  'nasa-breaking',
  'spaceflight-news',
  'hacker-news',
  'reliefweb-un',
  'pib-india-hi',
  'google-rss-bihar-hi',
  'google-rss-india-hi',
  'google-rss-nation-hi',
  'google-rss-business-hi',
  'google-rss-sports-hi',
  'google-rss-world-hi'
];

export const DEFAULT_NEWS_SOURCES = [
  {
    slug: 'google-rss-bihar-en',
    name: 'Google News India - Bihar & Patna',
    sourceType: 'DISCOVERY_RSS',
    region: 'BIHAR',
    language: 'en',
    feedUrl: 'https://news.google.com/rss/search?q=bihar+OR+patna+when:1d&hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'google-rss-india-en',
    name: 'Google News India - Top Stories',
    sourceType: 'DISCOVERY_RSS',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'google-rss-nation-en',
    name: 'Google News India - National Breaking',
    sourceType: 'DISCOVERY_RSS',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://news.google.com/rss/headlines/section/topic/NATION?hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'google-rss-business-en',
    name: 'Google News India - Business & Markets',
    sourceType: 'DISCOVERY_RSS',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'google-rss-sports-en',
    name: 'Google News India - Sports Top News',
    sourceType: 'DISCOVERY_RSS',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'google-rss-world-en',
    name: 'Google News India - World Top News',
    sourceType: 'DISCOVERY_RSS',
    region: 'WORLD',
    language: 'en',
    feedUrl: 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-IN&gl=IN&ceid=IN:en',
    licenseType: 'DISCOVERY_METADATA_ONLY',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_3_DISCOVERY_ONLY',
    isEnabled: true
  },
  {
    slug: 'pib-india-en',
    name: 'Press Information Bureau (PIB) India - EN',
    sourceType: 'OFFICIAL_GOV',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3',
    licenseType: 'GOVT_INDIA_PUBLIC_ATTRIBUTION',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_1_OFFICIAL',
    isEnabled: true
  },
  {
    slug: 'rbi-press',
    name: 'Reserve Bank of India (RBI) Press Releases',
    sourceType: 'OFFICIAL_GOV',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://rbi.org.in/pressreleases_rss.xml',
    licenseType: 'OFFICIAL_CENTRAL_BANK_RELEASE',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_1_OFFICIAL',
    isEnabled: true
  },
  {
    slug: 'sachet-ndma',
    name: 'NDMA SACHET Weather & Disaster Alerts',
    sourceType: 'OFFICIAL_GOV',
    region: 'INDIA',
    language: 'en',
    feedUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchAllAlertDetails',
    licenseType: 'NDMA_PUBLIC_ALERT_CAP',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_1_OFFICIAL',
    isEnabled: true
  },
  {
    slug: 'gdelt-india-bihar',
    name: 'GDELT DOC 2.0 - India & Bihar',
    sourceType: 'OPEN_DATA',
    region: 'BIHAR',
    language: 'en',
    feedUrl:
      'https://api.gdeltproject.org/api/v2/doc/doc?query=(India%20OR%20Bihar%20OR%20Patna)%20sourcelang:eng&mode=artlist&format=json&maxrecords=12&timespan=12h&sort=DateDesc',
    licenseType: 'GDELT_UNLIMITED_WITH_CITATION',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_2_OPEN_VERIFIED',
    isEnabled: true
  },
  {
    slug: 'gdelt-world',
    name: 'GDELT DOC 2.0 - Global Affairs',
    sourceType: 'OPEN_DATA',
    region: 'WORLD',
    language: 'en',
    feedUrl:
      'https://api.gdeltproject.org/api/v2/doc/doc?query=(diplomacy%20OR%20economy%20OR%20summit%20OR%20crisis)%20sourcelang:eng&mode=artlist&format=json&maxrecords=10&timespan=12h&sort=DateDesc',
    licenseType: 'GDELT_UNLIMITED_WITH_CITATION',
    commercialAllowed: true,
    attributionRequired: true,
    credibilityTier: 'TIER_2_OPEN_VERIFIED',
    isEnabled: true
  }
];

function decodeXml(str = '') {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferTopicFromText(text = '', defaultTopic = 'national') {
  const t = String(text || '').toLowerCase();
  if (/(patna|bihar|gaya|muzaffarpur|bhagalpur|darbhanga|नालंदा|पटना|बिहार|नीतीश|तेजस्वी)/i.test(t)) return 'bihar';
  if (/(rbi|reserve bank|repo|inflation|bank|upi|rupee|sensex|nifty|gdp|economy|finance|शेयर|बाजार|कारोबार)/i.test(t)) return 'business';
  if (/(cabinet|parliament|modi|minister|ministry|pib|supreme court|election|policy|संसद|कैबिनेट|चुनाव|सरकार)/i.test(t)) return 'politics';
  if (/(cricket|match|tournament|olympic|ipl|sports|football|क्रिकेट|मैच|खेल)/i.test(t)) return 'sports';
  if (/(ai|tech|software|cyber|startup|isro|smartphone|टेक|तकनीक)/i.test(t)) return 'tech';
  return defaultTopic;
}

export function buildContentHash(sourceSlug, title, link) {
  const clean = `${sourceSlug}|${String(title || '').toLowerCase().trim()}|${String(link || '').split('?')[0].toLowerCase().trim()}`;
  return crypto.createHash('sha256').update(clean).digest('hex');
}

async function fetchWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/rss+xml, application/xml, text/xml, application/json, */*'
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

function parseRssXmlItems(xmlText = '', sourceMeta, targetIstDate) {
  const itemMatches = String(xmlText || '').match(/<item>[\s\S]*?<\/item>/g) || [];
  const results = [];

  for (const rawItem of itemMatches.slice(0, 18)) {
    const titleMatch = rawItem.match(/<title>([\s\S]*?)<\/title>/i);
    const linkMatch = rawItem.match(/<link>([\s\S]*?)<\/link>/i);
    const pubDateMatch = rawItem.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const descMatch = rawItem.match(/<description>([\s\S]*?)<\/description>/i);
    const subSourceMatch = rawItem.match(/<source[^>]*>([\s\S]*?)<\/source>/i);

    const rawTitle = decodeXml(titleMatch?.[1] || '');
    const cleanTitle =
      sourceMeta.sourceType === 'DISCOVERY_RSS'
        ? rawTitle.replace(/\s+[-–—]\s+[^-–—]{2,60}$/, '').trim()
        : rawTitle;
    const link = decodeXml(linkMatch?.[1] || '');
    const rawDesc = decodeXml(descMatch?.[1] || '').slice(0, 320);

    if (!cleanTitle || cleanTitle.length < 15 || !link || JUNK_NOISE_REGEX.test(cleanTitle)) continue;

    const pubDateStr = pubDateMatch?.[1] || new Date().toISOString();
    const freshness = validateItemFreshness(pubDateStr, targetIstDate);
    if (!freshness.isValid) continue;

    const publishedAt = new Date(pubDateStr);
    const discoveredOutlet = subSourceMatch?.[1] ? decodeXml(subSourceMatch[1]) : '';
    const displaySource = discoveredOutlet ? `${sourceMeta.name} (${discoveredOutlet})` : sourceMeta.name;

    const isBihar = /बिहार|bihar|patna|पटना|gaya|muzaffarpur|bhagalpur|darbhanga/i.test(`${cleanTitle} ${rawDesc}`);
    const region = isBihar ? 'BIHAR' : sourceMeta.region;

    results.push({
      sourceSlug: sourceMeta.slug,
      sourceName: displaySource,
      sourceUrl: link,
      title: cleanTitle,
      summary: sourceMeta.sourceType === 'DISCOVERY_RSS' ? '' : rawDesc,
      publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
      hoursAgo: freshness.hoursAgo,
      region,
      language: sourceMeta.language,
      topic: inferTopicFromText(`${cleanTitle} ${rawDesc}`, region === 'WORLD' ? 'world' : region === 'BIHAR' ? 'bihar' : 'national'),
      licenseTag: sourceMeta.licenseType,
      credibilityTier: sourceMeta.credibilityTier
    });
  }

  return results;
}

async function fetchSachetNdmaAlerts(sourceMeta, targetIstDate) {
  const res = await fetchWithTimeout(sourceMeta.feedUrl, 7000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const alerts = await res.json();
  if (!Array.isArray(alerts)) return [];

  const items = [];
  for (const a of alerts.slice(0, 20)) {
    const headline = String(a.warning_message || a.disaster_type || '').trim();
    const area = String(a.area_description || 'India').trim();
    const isBiharFocus = /bihar|patna|gaya|muzaffarpur|bhagalpur|darbhanga|kosi|gandak/i.test(`${headline} ${area}`);
    const isSevere = /WARNING|RED|ORANGE|CYCLONE|FLOOD|EARTHQUAKE|HEATWAVE|LIGHTNING|THUNDERSTORM/i.test(
      `${a.severity || ''} ${a.disaster_type || ''}`
    );

    // Keep Bihar alerts + severe India warnings (filter out minor routine fog across unrelated states)
    if (!headline || (!isBiharFocus && !isSevere)) continue;

    const startMs = a.effective_start_time
      ? Date.parse(String(a.effective_start_time).replace(' IST ', ' +0530 '))
      : Date.now();
    const pubDate = Number.isNaN(startMs) ? new Date() : new Date(startMs);
    const freshness = validateItemFreshness(pubDate.toISOString(), targetIstDate);
    if (!freshness.isValid) continue;

    items.push({
      sourceSlug: sourceMeta.slug,
      sourceName: `${sourceMeta.name} (${a.alert_source || 'NDMA'})`,
      sourceUrl: `https://sachet.ndma.gov.in/#alert-${a.identifier || ''}`,
      title: `${area} - ${a.disaster_type || 'Weather Alert'}: ${headline.slice(0, 120)}`,
      summary: `Area: ${area}. Severity: ${a.severity || 'ALERT'}. Official NDMA/IMD Alert.`,
      publishedAt: pubDate,
      hoursAgo: freshness.hoursAgo,
      region: isBiharFocus ? 'BIHAR' : 'INDIA',
      language: 'en',
      topic: isBiharFocus ? 'bihar' : 'national',
      licenseTag: sourceMeta.licenseType,
      credibilityTier: sourceMeta.credibilityTier
    });
  }
  return items;
}

// Enforce GDELT DOC 2.0 minimum 5.5s gap between requests so it never triggers HTTP 429
let lastGdeltCallAt = 0;

async function fetchGdeltArticles(sourceMeta, targetIstDate) {
  const elapsed = Date.now() - lastGdeltCallAt;
  if (lastGdeltCallAt > 0 && elapsed < 5600) {
    await new Promise((r) => setTimeout(r, 5600 - elapsed));
  }
  lastGdeltCallAt = Date.now();

  const res = await fetchWithTimeout(sourceMeta.feedUrl, 10000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  const list = Array.isArray(payload?.articles) ? payload.articles : [];

  const results = [];
  for (const a of list) {
    if (!a.title || !a.url || JUNK_NOISE_REGEX.test(a.title)) continue;
    let pub = new Date();
    if (a.seendate) {
      const m = String(a.seendate).match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})?(\d{2})?(\d{2})?/);
      if (m) {
        pub = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}Z`);
      }
    }
    const freshness = validateItemFreshness(pub.toISOString(), targetIstDate);
    if (!freshness.isValid) continue;

    const isBihar = /bihar|patna|gaya|muzaffarpur/i.test(a.title);
    const region = isBihar ? 'BIHAR' : sourceMeta.region;

    results.push({
      sourceSlug: sourceMeta.slug,
      sourceName: `GDELT (${a.domain || 'Wire'})`,
      sourceUrl: a.url,
      title: String(a.title).trim(),
      summary: '',
      publishedAt: pub,
      hoursAgo: freshness.hoursAgo,
      region,
      language: 'en',
      topic: inferTopicFromText(a.title, region === 'WORLD' ? 'world' : 'national'),
      licenseTag: sourceMeta.licenseType,
      credibilityTier: sourceMeta.credibilityTier
    });
  }
  return results;
}

/**
 * Ensures clean Bihar, India & World sources exist and removes retired space/foreign-tech test feeds
 */
export async function ensureDefaultSourcesSeeded() {
  await prisma.newsSource.deleteMany({
    where: { slug: { in: RETIRED_SOURCE_SLUGS } }
  });

  for (const src of DEFAULT_NEWS_SOURCES) {
    await prisma.newsSource.upsert({
      where: { slug: src.slug },
      update: {
        name: src.name,
        sourceType: src.sourceType,
        region: src.region,
        language: src.language,
        feedUrl: src.feedUrl,
        licenseType: src.licenseType,
        commercialAllowed: src.commercialAllowed,
        attributionRequired: src.attributionRequired,
        credibilityTier: src.credibilityTier
      },
      create: src
    });
  }
}

/**
 * Fetch and normalize today's verified items from a configured source
 */
export async function fetchNormalizedFromSource(source) {
  if (!source?.isEnabled) return [];
  const targetIstDate = getIstDateString();

  if (source.slug === 'sachet-ndma') return fetchSachetNdmaAlerts(source, targetIstDate);
  if (source.slug.startsWith('gdelt-')) return fetchGdeltArticles(source, targetIstDate);

  const res = await fetchWithTimeout(source.feedUrl, 8000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  return parseRssXmlItems(xml, source, targetIstDate);
}
