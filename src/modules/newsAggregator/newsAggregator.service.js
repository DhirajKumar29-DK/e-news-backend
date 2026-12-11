/**
 * Semi-Automatic News Aggregation & Editorial Draft Synthesis Orchestrator
 * Coordinates source fetching -> clustering & evidence verification -> AI original rewrite
 * directly into Admin Panel Review Queue (PENDING_REVIEW). Never auto-publishes unreviewed news.
 */

import { prisma } from '../../config/db.js';
import { invalidateCacheNamespace } from '../../config/cache.js';
import { getActiveAiCredentials } from '../aiSettings/aiSettings.service.js';
import { callUniversalAI } from '../aiSettings/universalAiGateway.js';
import { stripAllMediaChannelNames } from '../epaper/realtimeNews.service.js';
import { ensureDefaultSourcesSeeded, fetchNormalizedFromSource } from './newsSources.service.js';
import { clusterAndVerifyIngestedItems } from './newsVerifier.service.js';

function slugifyTitle(text = '') {
  const base = String(text || 'news')
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return `${base || 'story'}-${Date.now().toString(36).slice(-5)}`;
}

function mapRegionToState(region = 'INDIA', topic = '', text = '') {
  const combined = `${region} ${topic} ${text}`.toLowerCase();
  if (/bihar|patna|gaya|muzaffarpur|bhagalpur|darbhanga|नालंदा|बिहार|पटना/.test(combined)) {
    return 'bihar';
  }
  return region === 'WORLD' ? null : null;
}

function mapTopicToCategory(topic = 'general') {
  const valid = new Set(['national', 'bihar', 'politics', 'business', 'sports', 'tech', 'world', 'entertainment']);
  const norm = String(topic || '').toLowerCase().trim();
  if (valid.has(norm)) return norm;
  if (norm === 'general') return 'national';
  return 'national';
}

function formatVerificationNotes(cluster, evidenceSources = [], factCheck = {}) {
  const sourceList = evidenceSources
    .slice(0, 5)
    .map((s, idx) => `${idx + 1}. ${s.name} [${s.tier || 'OPEN'}] -> ${s.url}`)
    .join('\n');

  const fcLine =
    factCheck?.status && factCheck.status !== 'NOT_CONFIGURED'
      ? `Fact Check Lookup: ${factCheck.status}${factCheck.claims?.[0]?.rating ? ` (${factCheck.claims[0].rating})` : ''}`
      : 'Fact Check Lookup: Cross-source & official authority validation applied';

  return [
    `Status: ${cluster.verificationStatus} (Score: ${cluster.credibilityScore}/100, Sources: ${cluster.sourceCount})`,
    fcLine,
    'Evidence Trail (Admin Reference Only):',
    sourceList || 'No external link recorded'
  ].join('\n');
}

/**
 * Generates an original English news draft strictly grounded in verified cluster facts,
 * stripping third-party channel names and avoiding copied photos or scraped text.
 */
async function draftOriginalEnglishArticleWithAI(cluster, evidenceSources = []) {
  const factsBlock = evidenceSources
    .slice(0, 5)
    .map((s, idx) => {
      const label = s.tier === 'TIER_1_OFFICIAL' ? stripAllMediaChannelNames(s.name || 'Official Release') : `Verified Report #${idx + 1}`;
      return `Item ${idx + 1}: ${label} (${s.publishedAt ? new Date(s.publishedAt).toISOString() : 'Today'})`;
    })
    .join('\n');

  const systemInstruction =
    'You are a senior English news editor for our independent digital newspaper. ALWAYS write 100% in crisp, clear, journalistic ENGLISH even if the brief is in Hindi. ' +
    'Write 100% original news strictly from verified facts. NEVER copy competitor phrasing, NEVER invent unconfirmed vote counts, figures, prices, dates, or quotes, and NEVER mention ANY external newspaper, TV channel, website, or news agency (such as ANI, PTI, IANS, UNI, Reuters, AFP, AP, Bloomberg, BBC, CNN, Dainik Bhaskar, Jagran, AajTak, Lallantop, Inshorts, NDTV, Times of India, Hindustan Times, etc.).';

  const prompt = `Convert this verified top news brief into an original ENGLISH website news draft in strict JSON:
Event Title Brief: ${stripAllMediaChannelNames(cluster.canonicalTitle)}
Additional Verified Summary: ${stripAllMediaChannelNames(cluster.summary || '') || 'None'}
Topic: ${cluster.topic} | Region: ${cluster.region}
Corroboration:
${factsBlock}

STRICT RULE: Do NOT fabricate vote counts, rupee figures, times, or quotes not given in the brief. NEVER mention or credit any other newspaper, TV channel, news website, or news agency anywhere in your output. Keep the report crisp, authoritative, and factually disciplined in 2 to 3 clean English paragraphs.

Return JSON ONLY (ALL text in crisp professional English) with keys:
{
  "title": "Crisp accurate English headline (9-15 words)",
  "subHeadline": "Short English deck summarizing core development (12-18 words)",
  "content": "2 to 3 clean English paragraphs (approx 110-180 words) explaining only verified facts clearly",
  "bulletPoints": ["Key fact 1 in English", "Key fact 2 in English", "Key fact 3 in English"],
  "summary": "2-sentence English summary for Admin review"
}`;

  try {
    const creds = await getActiveAiCredentials();
    if (creds?.apiKey) {
      const res = await callUniversalAI({
        provider: creds.provider,
        model: creds.model,
        apiKey: creds.apiKey,
        prompt,
        systemInstruction,
        temperature: 0.25,
        maxTokens: 2800,
        timeoutMs: 25000
      });

      const raw = res?.rawText || res?.text || '';
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed?.title && parsed?.content) {
          return {
            title: stripAllMediaChannelNames(parsed.title),
            subHeadline: stripAllMediaChannelNames(parsed.subHeadline || ''),
            content: stripAllMediaChannelNames(parsed.content),
            bulletPoints: Array.isArray(parsed.bulletPoints)
              ? parsed.bulletPoints.map((b) => stripAllMediaChannelNames(String(b)))
              : [],
            summary: stripAllMediaChannelNames(parsed.summary || '')
          };
        }
      }
    }
  } catch (aiErr) {
    console.warn('[NewsAggregator] AI English rewrite fallback active:', aiErr.message);
  }

  // Deterministic grounded fallback (never fabricates unverified prose)
  const cleanTitle = stripAllMediaChannelNames(cluster.canonicalTitle);
  const cleanSummary = stripAllMediaChannelNames(cluster.summary || '');
  const regionLabel = cluster.region === 'BIHAR' ? 'Bihar' : cluster.region === 'INDIA' ? 'India' : 'World';
  return {
    title: cleanTitle,
    subHeadline: `${regionLabel} Desk: Top Breaking Update`,
    content: [
      cleanTitle + (cleanSummary ? ` — ${cleanSummary}` : '.'),
      `Based on verified reporting across ${cluster.sourceCount} tracked news source(s), this development has been flagged for editorial desk review prior to publication.`
    ].join('\n\n'),
    bulletPoints: [cleanTitle],
    summary: cleanSummary || cleanTitle
  };
}

/**
 * Promote a verified NewsEventCluster into Article table as PENDING_REVIEW for Admin editorial approval.
 */
export async function synthesizeArticleDraftFromCluster(clusterId, options = {}) {
  const cluster = await prisma.newsEventCluster.findUnique({
    where: { id: clusterId },
    include: { items: true }
  });
  if (!cluster) {
    return { skipped: true, reason: 'Cluster not found' };
  }
  if (cluster.promotedArticleId && !options.force) {
    return { skipped: true, reason: 'Already sent to Admin Review Queue', articleId: cluster.promotedArticleId };
  }
  if (cluster.verificationStatus === 'FACT_CHECK_FLAGGED' && !options.force) {
    return { skipped: true, reason: 'Blocked by Fact-Check Warning' };
  }

  let evidence = { sources: [], factCheck: {} };
  if (cluster.evidenceJson) {
    try {
      evidence = JSON.parse(cluster.evidenceJson);
    } catch {}
  }

  const sourcesList = evidence.sources?.length
    ? evidence.sources
    : cluster.items.map((it) => ({
        slug: it.sourceSlug,
        name: it.sourceName,
        url: it.sourceUrl,
        publishedAt: it.publishedAt
      }));

  const primaryOfficial = sourcesList.find((s) => s.tier === 'TIER_1_OFFICIAL') || sourcesList[0];
  const drafted = await draftOriginalEnglishArticleWithAI(cluster, sourcesList);
  const category = mapTopicToCategory(cluster.topic);
  const state = mapRegionToState(cluster.region, cluster.topic, `${cluster.canonicalTitle} ${cluster.summary}`);
  const wordCount = (drafted.content || '').split(/\s+/).filter(Boolean).length;

  const created = await prisma.article.create({
    data: {
      title: drafted.title,
      slug: slugifyTitle(drafted.title || cluster.canonicalTitle),
      subHeadline: drafted.subHeadline || null,
      content: drafted.content,
      category,
      state,
      authorName: cluster.officialConfirmed ? 'Official News Desk (AI Draft)' : 'Top News Desk (AI Draft)',
      bulletPoints: JSON.stringify(drafted.bulletPoints || []),
      tags: JSON.stringify([cluster.region.toLowerCase(), category, 'ai-aggregated']),
      status: 'PENDING_REVIEW', // Strictly semi-automatic: waits for Admin approval
      isAiAggregated: true,
      sourceType: cluster.officialConfirmed ? 'OFFICIAL_GOV' : 'AI_SYNTHESIS',
      sourceName: cluster.officialConfirmed ? (primaryOfficial?.name || 'Official Release') : 'Editorial Desk',
      sourceUrl: primaryOfficial?.url || null,
      verificationStatus: cluster.verificationStatus,
      credibilityScore: cluster.credibilityScore,
      verificationNotes: formatVerificationNotes(cluster, sourcesList, evidence.factCheck),
      clusterId: cluster.id,
      submittedAt: new Date(),
      readTimeMinutes: Math.max(1, Math.ceil(wordCount / 180))
    }
  });

  await prisma.newsEventCluster.update({
    where: { id: cluster.id },
    data: {
      promotedArticleId: created.id,
      status: 'DRAFTED'
    }
  });

  return {
    success: true,
    articleId: created.id,
    title: created.title,
    verificationStatus: created.verificationStatus
  };
}

/**
 * Full Aggregation Cycle:
 * 1. Ensures default verified sources exist
 * 2. Fetches all enabled sources
 * 3. Deduplicates, clusters, and verifies evidence
 * 4. Creates up to `maxAutoDrafts` new PENDING_REVIEW drafts ONLY from official or corroborated events
 */
export async function runNewsAggregationCycle({ regionFilter = null, maxAutoDrafts = 4 } = {}) {
  await ensureDefaultSourcesSeeded();

  const sources = await prisma.newsSource.findMany({
    where: {
      isEnabled: true,
      ...(regionFilter ? { region: regionFilter.toUpperCase() } : {})
    }
  });

  const allItems = [];
  const sourceStats = [];

  for (const src of sources) {
    try {
      const fetched = await fetchNormalizedFromSource(src);
      allItems.push(...fetched);
      await prisma.newsSource.update({
        where: { id: src.id },
        data: {
          lastFetchedAt: new Date(),
          lastStatus: 'OK',
          lastError: null,
          itemsCountLastRun: fetched.length
        }
      });
      sourceStats.push({ slug: src.slug, status: 'OK', count: fetched.length });
    } catch (err) {
      await prisma.newsSource.update({
        where: { id: src.id },
        data: {
          lastFetchedAt: new Date(),
          lastStatus: 'ERROR',
          lastError: String(err.message || 'Fetch error').slice(0, 300),
          itemsCountLastRun: 0
        }
      });
      sourceStats.push({ slug: src.slug, status: 'ERROR', error: err.message });
    }
  }

  const { itemsInserted, clustersTouched } = await clusterAndVerifyIngestedItems(allItems);

  // Pick ONLY top-ranked trending/breaking stories across India, Bihar, Business, Sports, World (min score 52).
  // Govt/Official announcements get least priority unless market trending.
  const limit = Math.max(0, Math.min(10, Number(maxAutoDrafts) || 4));
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const candidatePool = await prisma.newsEventCluster.findMany({
    where: {
      status: 'NEW',
      promotedArticleId: null,
      lastSeenAt: { gte: twentyFourHoursAgo },
      credibilityScore: { gte: 52 },
      verificationStatus: { in: ['MULTI_SOURCE_CORROBORATED', 'OFFICIAL_RELEASE'] }
    },
    orderBy: [{ credibilityScore: 'desc' }, { sourceCount: 'desc' }, { lastSeenAt: 'desc' }],
    take: 50
  });

  const trendingMarket = candidatePool
    .filter((c) => !c.officialConfirmed)
    .sort((a, b) => {
      const scoreDiff = (b.credibilityScore || 0) - (a.credibilityScore || 0);
      if (scoreDiff !== 0) return scoreDiff;
      return new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime();
    });

  const officialLeastPriority = candidatePool
    .filter((c) => c.officialConfirmed)
    .sort((a, b) => (b.credibilityScore || 0) - (a.credibilityScore || 0));

  // Build balanced trending mix (try to include Bihar + India + World/Business/Sports), then backfill max 1 official if space remains
  const selected = [];
  const usedIds = new Set();
  const pickNext = (predicate) => {
    const found = trendingMarket.find((c) => !usedIds.has(c.id) && predicate(c));
    if (found) {
      usedIds.add(found.id);
      selected.push(found);
    }
  };

  if (limit >= 1) pickNext((c) => c.region === 'BIHAR');
  if (limit >= 2) pickNext((c) => c.region === 'INDIA');
  if (limit >= 3) pickNext((c) => c.region === 'WORLD' || c.topic === 'business' || c.topic === 'sports');

  for (const cand of trendingMarket) {
    if (selected.length >= limit) break;
    if (!usedIds.has(cand.id)) {
      usedIds.add(cand.id);
      selected.push(cand);
    }
  }

  // Only add AT MOST 1 official announcement if fewer than `limit` market-trending stories existed
  if (selected.length < limit && officialLeastPriority.length > 0) {
    selected.push(officialLeastPriority[0]);
  }

  const promotableClusters = selected.slice(0, limit);

  const draftedArticles = [];
  for (const cluster of promotableClusters) {
    const draftRes = await synthesizeArticleDraftFromCluster(cluster.id);
    if (draftRes?.success) {
      draftedArticles.push(draftRes);
    }
  }

  return {
    sourcesChecked: sources.length,
    totalFetched: allItems.length,
    itemsInserted,
    clustersUpdated: clustersTouched.length,
    draftsCreatedForReview: draftedArticles.length,
    draftedArticles,
    sourceStats
  };
}

/**
 * Promote Admin-scheduled articles once their scheduledPublishAt arrives
 */
export async function publishDueScheduledArticles() {
  const now = new Date();
  const dueArticles = await prisma.article.findMany({
    where: {
      deletedAt: null,
      status: 'SCHEDULED',
      scheduledPublishAt: { lte: now }
    },
    select: { id: true, scheduledPublishAt: true }
  });

  if (dueArticles.length === 0) {
    return { publishedCount: 0 };
  }

  for (const art of dueArticles) {
    await prisma.article.update({
      where: { id: art.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: art.scheduledPublishAt || now
      }
    });
  }

  await invalidateCacheNamespace('articles');
  return { publishedCount: dueArticles.length };
}
