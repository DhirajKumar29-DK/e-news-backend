import { prisma } from '../../config/db.js';
import { sendSuccess, sendError } from '../../utils/response.js';
import { ensureDefaultSourcesSeeded } from './newsSources.service.js';
import { enqueueNewsJob, getNewsQueueStats } from './newsQueue.service.js';

export const getNewsSources = async (req, res, next) => {
  try {
    await ensureDefaultSourcesSeeded();
    const sources = await prisma.newsSource.findMany({
      orderBy: [{ credibilityTier: 'asc' }, { region: 'asc' }, { name: 'asc' }]
    });
    return sendSuccess(res, 'Configured news sources retrieved successfully', sources);
  } catch (error) {
    next(error);
  }
};

export const toggleNewsSource = async (req, res, next) => {
  try {
    const { slug } = req.params;
    const { isEnabled } = req.body || {};
    if (typeof isEnabled !== 'boolean') {
      return sendError(res, 'isEnabled boolean flag is required', null, 400);
    }
    const updated = await prisma.newsSource.update({
      where: { slug },
      data: { isEnabled }
    });
    return sendSuccess(res, `Source "${updated.name}" updated`, updated);
  } catch (error) {
    next(error);
  }
};

export const triggerAggregationSync = async (req, res, next) => {
  try {
    const { regionFilter = null, maxAutoDrafts = 4 } = req.body || {};
    const jobResult = await enqueueNewsJob('FETCH_ALL_SOURCES', {
      trigger: 'ADMIN_MANUAL',
      regionFilter,
      maxAutoDrafts: Math.min(10, Math.max(0, Number(maxAutoDrafts) || 4))
    });
    return sendSuccess(res, 'News aggregation sync executed/queued cleanly', jobResult);
  } catch (error) {
    next(error);
  }
};

export const getVerifiedClusters = async (req, res, next) => {
  try {
    const { status, region, limit = 30 } = req.query;
    const clusters = await prisma.newsEventCluster.findMany({
      where: {
        ...(status && status !== 'ALL' ? { status } : {}),
        ...(region && region !== 'ALL' ? { region: String(region).toUpperCase() } : {})
      },
      orderBy: [{ officialConfirmed: 'desc' }, { credibilityScore: 'desc' }, { lastSeenAt: 'desc' }],
      take: Math.min(100, Math.max(1, Number(limit) || 30)),
      include: {
        items: {
          take: 5,
          orderBy: { publishedAt: 'desc' }
        }
      }
    });
    return sendSuccess(res, 'Verified event clusters retrieved successfully', clusters);
  } catch (error) {
    next(error);
  }
};

export const draftClusterToReviewQueue = async (req, res, next) => {
  try {
    const { id } = req.params;
    const force = Boolean(req.body?.force);
    const result = await enqueueNewsJob('VERIFY_AND_PREPARE_ARTICLE', {
      clusterId: id,
      options: { force }
    });
    return sendSuccess(res, 'Cluster submitted for AI draft synthesis into Review Queue', result);
  } catch (error) {
    next(error);
  }
};

export const getAggregationStats = async (req, res, next) => {
  try {
    await ensureDefaultSourcesSeeded();
    const [queueStats, activeSourcesCount, pendingAiDrafts, scheduledArticlesCount, totalClusters] = await Promise.all([
      getNewsQueueStats(),
      prisma.newsSource.count({ where: { isEnabled: true } }),
      prisma.article.count({ where: { deletedAt: null, status: 'PENDING_REVIEW', isAiAggregated: true } }),
      prisma.article.count({ where: { deletedAt: null, status: 'SCHEDULED' } }),
      prisma.newsEventCluster.count()
    ]);

    return sendSuccess(res, 'Aggregation pipeline health retrieved', {
      queue: queueStats,
      activeSourcesCount,
      pendingAiDrafts,
      scheduledArticlesCount,
      totalClusters
    });
  } catch (error) {
    next(error);
  }
};
