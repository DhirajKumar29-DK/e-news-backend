/**
 * Event Deduplication, Multi-Source Clustering & Importance-Aware Credibility Verifier
 * Combines source-authority tiers, cross-outlet corroboration, market trend prominence,
 * and optional Google Fact Check API lookup so only genuinely important, verified events rise to top.
 */

import crypto from 'crypto';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import {
  calculateStorySimilarity,
  getSignificantTokens,
  scoreAndRankNewsArticles,
  getIstDateString
} from '../epaper/realtimeNews.service.js';
import { buildContentHash } from './newsSources.service.js';

const TIER_WEIGHTS = {
  // Trending market consensus beats routine official announcements; official releases still tag clearly
  TIER_1_OFFICIAL: 12,
  TIER_2_OPEN_VERIFIED: 20,
  TIER_3_DISCOVERY_ONLY: 22
};

export function buildClusterKey(title = '') {
  const tokens = getSignificantTokens(title).slice(0, 6).sort().join('-');
  return crypto
    .createHash('sha1')
    .update(tokens || String(title).toLowerCase().slice(0, 80))
    .digest('hex')
    .slice(0, 20);
}

/**
 * Queries Google Fact Check Tools API (Claim Search) when GOOGLE_FACT_CHECK_API_KEY is configured.
 */
export async function lookupGoogleFactCheckClaims(queryText = '') {
  const apiKey = (env.GOOGLE_FACT_CHECK_API_KEY || '').trim();
  const cleanQuery = getSignificantTokens(queryText).slice(0, 5).join(' ').trim();
  if (!apiKey || !cleanQuery) {
    return { status: apiKey ? 'NO_MATCH' : 'NOT_CONFIGURED', claims: [] };
  }

  try {
    const url = `https://factchecktools.googleapis.com/v1alpha1/claims:search?query=${encodeURIComponent(
      cleanQuery
    )}&languageCode=hi,en&pageSize=3&key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return { status: 'LOOKUP_UNAVAILABLE', claims: [] };

    const data = await res.json();
    const claims = Array.isArray(data?.claims) ? data.claims : [];
    if (claims.length === 0) return { status: 'NO_MATCH', claims: [] };

    const formatted = claims.map((c) => ({
      text: c.text || '',
      claimant: c.claimant || '',
      publisher: c.claimReview?.[0]?.publisher?.name || '',
      rating: c.claimReview?.[0]?.textualRating || '',
      url: c.claimReview?.[0]?.url || ''
    }));

    const hasFlaggedFalse = formatted.some((c) =>
      /(false|fake|misleading|altered|fabricated|गलत|भ्रामक|फर्जी)/i.test(c.rating)
    );

    return {
      status: hasFlaggedFalse ? 'FLAGGED_FALSE_OR_MISLEADING' : 'EXISTING_CHECK_FOUND',
      claims: formatted
    };
  } catch {
    return { status: 'LOOKUP_UNAVAILABLE', claims: [] };
  }
}

/**
 * Deterministic multi-signal verification & market-trend ranking.
 * Trending & multi-source news gets TOP priority; routine Govt releases receive least priority
 * unless also breaking/trending in the news market.
 */
export function evaluateClusterCredibility(
  clusterItems = [],
  factCheckResult = { status: 'NO_MATCH', claims: [] },
  rankedScore = 0
) {
  const distinctSlugs = new Set(clusterItems.map((i) => i.sourceSlug));
  const distinctSources = new Set(clusterItems.map((i) => i.sourceName));
  const hasOfficial = clusterItems.some((i) => i.credibilityTier === 'TIER_1_OFFICIAL');
  const hasOpenVerified = clusterItems.some((i) => i.credibilityTier === 'TIER_2_OPEN_VERIFIED');
  const hasDiscoveryNews = clusterItems.some((i) => i.credibilityTier === 'TIER_3_DISCOVERY_ONLY');
  const isBihar = clusterItems.some((i) => i.region === 'BIHAR');
  const isIndia = clusterItems.some((i) => i.region === 'INDIA');

  // Market Trend & Importance drives score (up to ~98 for hot trending multi-outlet breaking news)
  let score = Math.round(Number(rankedScore) || 35);

  if (!hasOfficial && (hasDiscoveryNews || hasOpenVerified)) {
    score += 14;
  } else if (hasOfficial) {
    // Govt announcements stay lower than hot trending market news unless actually trending
    score = Math.min(score, 48) + TIER_WEIGHTS.TIER_1_OFFICIAL;
  }

  const sourceCount = Math.max(distinctSlugs.size, distinctSources.size);
  if (sourceCount >= 4) score += 22;
  else if (sourceCount === 3) score += 16;
  else if (sourceCount === 2) score += 10;

  if (isBihar) score += 8;
  else if (isIndia) score += 4;

  let verificationStatus = 'SINGLE_SOURCE_UNVERIFIED';
  if (factCheckResult.status === 'FLAGGED_FALSE_OR_MISLEADING') {
    verificationStatus = 'FACT_CHECK_FLAGGED';
    score = Math.min(score, 25);
  } else if (hasOfficial) {
    verificationStatus = 'OFFICIAL_RELEASE';
  } else if (sourceCount >= 2 || rankedScore >= 48) {
    verificationStatus = 'MULTI_SOURCE_CORROBORATED';
  }

  return {
    sourceCount,
    officialConfirmed: hasOfficial,
    credibilityScore: Math.max(15, Math.min(100, Math.round(score))),
    verificationStatus,
    factCheckStatus: factCheckResult.status,
    evidence: {
      sources: clusterItems.map((i) => ({
        slug: i.sourceSlug,
        name: i.sourceName,
        url: i.sourceUrl,
        tier: i.credibilityTier,
        license: i.licenseTag,
        publishedAt: i.publishedAt
      })),
      factCheck: factCheckResult
    }
  };
}

/**
 * Score, deduplicate, cluster, and evaluate verification + market-importance across ingested items.
 */
export async function clusterAndVerifyIngestedItems(normalizedItems = []) {
  if (!Array.isArray(normalizedItems) || normalizedItems.length === 0) {
    return { itemsInserted: 0, clustersTouched: [] };
  }

  // Score all incoming items against Google Trends India & Top Breaking Wire prominence
  const scoreReadyInput = normalizedItems.map((it) => ({
    ...it,
    headline: it.title,
    snippet: it.summary || '',
    source: it.sourceName,
    link: it.sourceUrl
  }));
  const rankedItems = await scoreAndRankNewsArticles(scoreReadyInput, getIstDateString());
  const scoreMap = new Map(rankedItems.map((r) => [buildContentHash(r.sourceSlug, r.title, r.sourceUrl), r.importanceScore || 45]));

  // Only match against recent 24h clusters so stale news stays separated
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const activeClusters = await prisma.newsEventCluster.findMany({
    where: { lastSeenAt: { gte: twentyFourHoursAgo } },
    include: { items: true },
    orderBy: { lastSeenAt: 'desc' },
    take: 150
  });

  const touchedClusterIds = new Set();
  let itemsInserted = 0;

  for (const item of normalizedItems) {
    const contentHash = buildContentHash(item.sourceSlug, item.title, item.sourceUrl);
    const existingItem = await prisma.ingestedNewsItem.findUnique({ where: { contentHash } });
    if (existingItem) continue;

    const isRssRegional = item.credibilityTier === 'TIER_3_DISCOVERY_ONLY' && (item.region === 'BIHAR' || item.region === 'INDIA');
    const itemMarketScore = Math.round(scoreMap.get(contentHash) || 45);
    const initialEval = evaluateClusterCredibility([item], { status: 'NO_MATCH', claims: [] }, itemMarketScore);

    let matchedCluster = activeClusters.find(
      (c) => calculateStorySimilarity(c.canonicalTitle, item.title) >= 0.42
    );

    if (!matchedCluster) {
      const candidateKey = buildClusterKey(item.title);
      const uniqueKey = `${candidateKey}-${Date.now().toString(36).slice(-4)}`;
      matchedCluster = await prisma.newsEventCluster.create({
        data: {
          clusterKey: uniqueKey,
          canonicalTitle: item.title,
          summary: item.summary || '',
          topic: item.topic || 'national',
          region: item.region || 'INDIA',
          sourceCount: 1,
          officialConfirmed: item.credibilityTier === 'TIER_1_OFFICIAL',
          credibilityScore: initialEval.credibilityScore,
          verificationStatus: isRssRegional && itemMarketScore >= 42 ? 'MULTI_SOURCE_CORROBORATED' : initialEval.verificationStatus,
          firstSeenAt: item.publishedAt,
          lastSeenAt: item.publishedAt
        },
        include: { items: true }
      });
      activeClusters.unshift(matchedCluster);
    }

    const savedItem = await prisma.ingestedNewsItem.create({
      data: {
        sourceSlug: item.sourceSlug,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        contentHash,
        title: item.title,
        summary: item.summary || '',
        region: item.region || 'INDIA',
        language: item.language || 'hi',
        topic: item.topic || 'national',
        licenseTag: item.licenseTag || 'OPEN',
        publishedAt: item.publishedAt,
        clusterId: matchedCluster.id
      }
    });

    itemsInserted++;
    matchedCluster.items.push({ ...savedItem, credibilityTier: item.credibilityTier, marketScore: scoreMap.get(contentHash) || 45 });
    touchedClusterIds.add(matchedCluster.id);
  }

  const updatedClusters = [];
  for (const clusterId of touchedClusterIds) {
    const cluster = activeClusters.find((c) => c.id === clusterId);
    if (!cluster) continue;

    const enrichedItems = await Promise.all(
      cluster.items.map(async (it) => {
        if (it.credibilityTier) return it;
        const src = await prisma.newsSource.findUnique({
          where: { slug: it.sourceSlug },
          select: { credibilityTier: true }
        });
        return { ...it, credibilityTier: src?.credibilityTier || 'TIER_2_OPEN_VERIFIED' };
      })
    );

    const bestMarketScore = Math.max(
      ...enrichedItems.map((it) => Number(it.marketScore) || scoreMap.get(it.contentHash) || 45),
      45
    );
    const factCheck = await lookupGoogleFactCheckClaims(cluster.canonicalTitle);
    const evalResult = evaluateClusterCredibility(enrichedItems, factCheck, bestMarketScore);

    const bestSummary =
      enrichedItems.find((i) => i.summary && i.summary.length > 40)?.summary || cluster.summary || '';
    const preferEnglishTitle = enrichedItems.find((i) => !/[\u0900-\u097F]/.test(i.title || ''))?.title;
    const preferredRegion = enrichedItems.some((i) => i.region === 'BIHAR')
      ? 'BIHAR'
      : enrichedItems.some((i) => i.region === 'INDIA')
        ? 'INDIA'
        : cluster.region;

    const updated = await prisma.newsEventCluster.update({
      where: { id: cluster.id },
      data: {
        canonicalTitle: preferEnglishTitle || cluster.canonicalTitle,
        region: preferredRegion,
        summary: bestSummary,
        sourceCount: evalResult.sourceCount,
        officialConfirmed: evalResult.officialConfirmed,
        credibilityScore: evalResult.credibilityScore,
        verificationStatus: evalResult.verificationStatus,
        factCheckStatus: evalResult.factCheckStatus,
        evidenceJson: JSON.stringify(evalResult.evidence),
        lastSeenAt: new Date()
      }
    });
    updatedClusters.push(updated);
  }

  return {
    itemsInserted,
    clustersTouched: updatedClusters
  };
}
