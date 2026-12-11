import { prisma } from '../../config/db.js';
import { AppError } from '../../utils/appError.js';
import { cacheWrap, invalidateCacheNamespace } from '../../config/cache.js';
import { getAllCategories } from '../category/category.service.js';
import { broadcastPushNotification } from '../push/push.service.js';
import { INDIAN_STATES, normalizeStateSlug, getStateMeta } from '../../constants/indianStates.js';

const ARTICLE_CARD_SELECT = {
  id: true,
  title: true,
  slug: true,
  subHeadline: true,
  category: true,
  subCategory: true,
  state: true,
  featuredImage: true,
  featuredVideo: true,
  imageCaption: true,
  authorName: true,
  authorAvatar: true,
  bulletPoints: true,
  tags: true,
  isLeadStory: true,
  isTrending: true,
  status: true,
  viewsCount: true,
  likesCount: true,
  readTimeMinutes: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  reporterId: true
};

const PUBLIC_REPORTER_SELECT = {
  id: true,
  name: true,
  city: true,
  profileImage: true
};

async function clearArticleCacheIfPublic(prevStatus, nextStatus) {
  if (prevStatus === 'PUBLISHED' || nextStatus === 'PUBLISHED') {
    await invalidateCacheNamespace('articles');
  }
}

function triggerArticlePush(article) {
  try {
    const rawContent = article.content ? article.content.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() : '';
    const summary = article.subHeadline || rawContent.substring(0, 120) || 'ताज़ा खबर पढ़ने के लिए क्लिक करें';
    broadcastPushNotification({
      title: article.title,
      body: summary,
      image: article.featuredImage || null,
      url: `/news/${article.slug}`,
      tag: `article-${article.id}`
    }).catch(err => console.warn('[PushNotification] Article push broadcast error:', err.message));
  } catch (err) {
    console.warn('[PushNotification] triggerArticlePush error:', err.message);
  }
}

function slugify(text) {
  if (!text) return 'news-' + Date.now();
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\u0900-\u097F\-]+/g, '')
    .replace(/\-\-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

export const createArticle = async (data, user = null) => {
  const baseSlug = slugify(data.title);
  const uniqueSlug = `${baseSlug}-${Date.now()}`;

  const bulletPointsStr = Array.isArray(data.bulletPoints) 
    ? JSON.stringify(data.bulletPoints) 
    : (typeof data.bulletPoints === 'string' ? data.bulletPoints : null);

  const tagsStr = Array.isArray(data.tags) 
    ? data.tags.join(', ') 
    : (typeof data.tags === 'string' ? data.tags : null);

  // Security & Role-based status enforcement
  let finalStatus = data.status || 'PUBLISHED';
  let reporterId = null;
  let authorName = data.authorName || 'News Desk';
  let submittedAt = null;

  if (user && user.role === 'REPORTER') {
    // 1. Verify reporter is approved
    if (user.status !== 'APPROVED') {
      throw new AppError('Only approved reporters can submit or draft news articles. Your account is currently pending or suspended.', 403);
    }
    reporterId = user.id;
    authorName = user.name || 'Reporter Desk';
    
    // 2. Reporters can ONLY create DRAFT or submit for PENDING_REVIEW (Never PUBLISHED!)
    const requestedStatus = (data.status || 'PENDING_REVIEW').toUpperCase();
    if (requestedStatus === 'DRAFT') {
      finalStatus = 'DRAFT';
    } else {
      finalStatus = 'PENDING_REVIEW';
      submittedAt = new Date();
    }
  } else if (user && (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN')) {
    finalStatus = data.status || 'PUBLISHED';
    reporterId = data.reporterId || null;
    authorName = data.authorName || user.name || 'News Desk';
  }

  const createPayload = {
    title: data.title,
    slug: uniqueSlug,
    subHeadline: data.subHeadline || null,
    content: data.content,
    category: (data.category || 'national').toLowerCase(),
    subCategory: data.subCategory || null,
    state: normalizeStateSlug(data.state),
    featuredImage: data.featuredImage || null,
    featuredVideo: data.featuredVideo || null,
    imageCaption: data.imageCaption || null,
    authorName,
    authorAvatar: data.authorAvatar || null,
    bulletPoints: bulletPointsStr,
    tags: tagsStr,
    isLeadStory: user?.role === 'REPORTER' ? false : Boolean(data.isLeadStory),
    isTrending: user?.role === 'REPORTER' ? false : Boolean(data.isTrending),
    isIndexed: typeof data.isIndexed !== 'undefined' ? Boolean(data.isIndexed) : true,
    status: finalStatus,
    reporterId,
    submittedAt,
    publishedAt: finalStatus === 'PUBLISHED' ? (data.publishedAt ? new Date(data.publishedAt) : new Date()) : new Date(),
    metaTitle: data.metaTitle ? String(data.metaTitle).trim() : null,
    metaDescription: data.metaDescription ? String(data.metaDescription).trim() : null,
    metaKeywords: data.metaKeywords ? String(data.metaKeywords).trim() : null,
    canonicalUrl: data.canonicalUrl ? String(data.canonicalUrl).trim() : null,
  };

  try {
    const created = await prisma.article.create({
      data: createPayload,
      include: {
        reporter: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true
          }
        }
      }
    });
    if (Boolean(data.sendNotification ?? data.sendPushNotification) && created.status === 'PUBLISHED') {
      triggerArticlePush(created);
    }
    await clearArticleCacheIfPublic(null, created.status);
    return created;
  } catch (err) {
    if (err.message && (err.message.includes("isIndexed") || err.message.includes("metaTitle") || err.message.includes("Unknown argument") || err.message.includes("Unknown column"))) {
      delete createPayload.metaTitle;
      delete createPayload.metaDescription;
      delete createPayload.metaKeywords;
      delete createPayload.canonicalUrl;
      delete createPayload.isIndexed;
      const created = await prisma.article.create({
        data: createPayload
      });
      if (Boolean(data.sendNotification ?? data.sendPushNotification) && created.status === 'PUBLISHED') {
        triggerArticlePush(created);
      }
      await clearArticleCacheIfPublic(null, created.status);
      return created;
    }
    throw err;
  }
};

export const getArticles = async (query = {}, user = null) => {
  const {
    category,
    state,
    status,
    search,
    isLeadStory,
    isTrending,
    reporterId,
    reviewQueue,
    excludeUnreviewed,
    page = 1,
    limit = 10,
    sortBy = 'publishedAt',
    sortOrder = 'desc'
  } = query;

  const where = {
    deletedAt: null // Soft delete filter
  };

  // If user is a reporter querying their own list, strictly scope by reporterId
  if (user && user.role === 'REPORTER') {
    where.reporterId = user.id;
  } else if (reporterId) {
    where.reporterId = reporterId;
  }

  // Editorial Review Queue filter vs Articles CMS (excludes unaccepted queue items when requested)
  if (reviewQueue === 'true') {
    where.status = { in: ['PENDING_REVIEW', 'NEEDS_REVISION'] };
  } else if (excludeUnreviewed === 'true' && !where.reporterId) {
    const allowedCmsStatuses = ['PUBLISHED', 'DRAFT', 'SCHEDULED', 'APPROVED', 'UNPUBLISHED'];
    if (status && status !== 'all' && allowedCmsStatuses.includes(status)) {
      where.status = status;
    } else {
      where.status = { in: allowedCmsStatuses };
    }
  } else if (status && status !== 'all') {
    where.status = status;
  }

  if (category && category !== 'all' && category !== 'latest' && category !== 'latest-news') {
    where.category = category.toLowerCase();
  }

  if (state && state !== 'all') {
    if (state === 'any') {
      where.state = { not: null };
    } else {
      const normalizedState = normalizeStateSlug(state);
      if (normalizedState) {
        where.state = normalizedState;
      }
    }
  }

  if (typeof isLeadStory !== 'undefined') {
    where.isLeadStory = isLeadStory === 'true' || isLeadStory === true;
  }

  if (typeof isTrending !== 'undefined') {
    where.isTrending = isTrending === 'true' || isTrending === true;
  }

  if (search && search.trim() !== '') {
    where.OR = [
      { title: { contains: search.trim() } },
      { content: { contains: search.trim() } },
      { subHeadline: { contains: search.trim() } }
    ];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const skip = (pageNum - 1) * take;

  const isPublicCacheable =
    !user &&
    (!status || status === 'PUBLISHED') &&
    reviewQueue !== 'true' &&
    !reporterId;

  const executeQuery = async () => {
    const queryOptions = {
      where,
      skip,
      take,
      orderBy: {
        [sortBy]: sortOrder
      }
    };

    if (isPublicCacheable) {
      queryOptions.select = {
        ...ARTICLE_CARD_SELECT,
        reporter: {
          select: PUBLIC_REPORTER_SELECT
        }
      };
    } else {
      queryOptions.include = {
        reporter: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true,
            profileImage: true
          }
        }
      };
    }

    const [total, articles] = await Promise.all([
      prisma.article.count({ where }),
      prisma.article.findMany(queryOptions)
    ]);

    return {
      articles,
      pagination: {
        total,
        page: pageNum,
        limit: take,
        totalPages: Math.ceil(total / take)
      }
    };
  };

  if (isPublicCacheable) {
    const cacheKey = `list:${JSON.stringify({
      category: category || '',
      state: state || '',
      search: search?.trim() || '',
      isLeadStory: String(isLeadStory ?? ''),
      isTrending: String(isTrending ?? ''),
      page: pageNum,
      limit: take,
      sortBy,
      sortOrder
    })}`;
    return cacheWrap('articles', cacheKey, 45, executeQuery);
  }

  return executeQuery();
};

export const getArticleByIdOrSlug = async (idOrSlug, user = null) => {
  const fetchArticle = async () =>
    prisma.article.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: idOrSlug }, { slug: idOrSlug }]
      },
      include: {
        reporter: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true,
            profileImage: true,
            idProofUrl: true
          }
        }
      }
    });

  const article = !user
    ? await cacheWrap(
        'articles',
        `item:${idOrSlug}`,
        90,
        fetchArticle,
        (found) => Boolean(found && found.status === 'PUBLISHED')
      )
    : await fetchArticle();

  if (!article) return null;

  // Access rules:
  // If public (user is null or unauthenticated), only PUBLISHED articles can be read.
  if (!user && article.status !== 'PUBLISHED') {
    return null;
  }

  // If user is a reporter, they can only view if PUBLISHED or if it's their own submission
  if (user && user.role === 'REPORTER') {
    if (article.status !== 'PUBLISHED' && article.reporterId !== user.id) {
      throw new AppError('Access denied: You can only view your own drafts or review submissions', 403);
    }
  }

  // Increment view count if published
  if (article.status === 'PUBLISHED') {
    prisma.article.update({
      where: { id: article.id },
      data: { viewsCount: { increment: 1 } }
    }).catch(() => {});
  }

  return article;
};

export const updateArticle = async (id, data, user = null) => {
  const article = await prisma.article.findFirst({
    where: { id, deletedAt: null }
  });

  if (!article) {
    throw new AppError('Article not found', 404);
  }

  // Strict ownership check for reporters
  if (user && user.role === 'REPORTER') {
    if (user.status !== 'APPROVED') {
      throw new AppError('Only approved reporters can modify articles', 403);
    }
    if (article.reporterId !== user.id) {
      throw new AppError('Access denied: You do not have permission to modify this article', 403);
    }
    // Published articles cannot be modified directly by reporters
    if (article.status === 'PUBLISHED') {
      throw new AppError('Published articles cannot be edited directly. Please contact the editorial desk.', 403);
    }

    // Reporters can only transition between DRAFT and PENDING_REVIEW
    if (data.status) {
      const s = data.status.toUpperCase();
      if (s === 'PENDING_REVIEW' || s === 'SUBMIT') {
        data.status = 'PENDING_REVIEW';
        data.submittedAt = new Date();
      } else {
        data.status = 'DRAFT';
      }
    }
    // Prevent reporter from changing lead/trending/reporterId
    delete data.isLeadStory;
    delete data.isTrending;
    delete data.reporterId;
  }

  const updateData = { ...data };
  if (updateData.slug) {
    updateData.slug = slugify(updateData.slug);
  }

  if (Array.isArray(updateData.bulletPoints)) {
    updateData.bulletPoints = JSON.stringify(updateData.bulletPoints);
  }
  if (Array.isArray(updateData.tags)) {
    updateData.tags = updateData.tags.join(', ');
  }
  if (updateData.category) {
    updateData.category = updateData.category.toLowerCase();
  }
  if (typeof updateData.isLeadStory !== 'undefined') {
    updateData.isLeadStory = Boolean(updateData.isLeadStory);
  }
  if (typeof updateData.isTrending !== 'undefined') {
    updateData.isTrending = Boolean(updateData.isTrending);
  }
  if (typeof updateData.isIndexed !== 'undefined') {
    updateData.isIndexed = Boolean(updateData.isIndexed);
  }

  // Sanitize SEO fields
  if (typeof updateData.metaTitle !== 'undefined') {
    updateData.metaTitle = updateData.metaTitle ? String(updateData.metaTitle).trim() : null;
  }
  if (typeof updateData.metaDescription !== 'undefined') {
    updateData.metaDescription = updateData.metaDescription ? String(updateData.metaDescription).trim() : null;
  }
  if (typeof updateData.metaKeywords !== 'undefined') {
    updateData.metaKeywords = updateData.metaKeywords ? String(updateData.metaKeywords).trim() : null;
  }
  if (typeof updateData.canonicalUrl !== 'undefined') {
    updateData.canonicalUrl = updateData.canonicalUrl ? String(updateData.canonicalUrl).trim() : null;
  }

  // Strict whitelist of recognized Article schema fields
  if (typeof updateData.state !== 'undefined') {
    updateData.state = normalizeStateSlug(updateData.state);
  }

  const allowedFields = [
    'title', 'slug', 'subHeadline', 'content', 'category', 'subCategory', 'state',
    'featuredImage', 'featuredVideo', 'imageCaption', 'authorName', 'authorAvatar',
    'bulletPoints', 'tags', 'isLeadStory', 'isTrending', 'status',
    'viewsCount', 'likesCount', 'readTimeMinutes', 'publishedAt',
    'metaTitle', 'metaDescription', 'metaKeywords', 'canonicalUrl', 'isIndexed',
    'reporterId', 'adminFeedback', 'submittedAt', 'reviewedAt', 'reviewedBy'
  ];

  const sanitizedData = {};
  for (const field of allowedFields) {
    if (typeof updateData[field] !== 'undefined') {
      sanitizedData[field] = updateData[field];
    }
  }

  try {
    const updated = await prisma.article.update({
      where: { id },
      data: sanitizedData,
      include: {
        reporter: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true
          }
        }
      }
    });
    if (Boolean(data.sendNotification ?? data.sendPushNotification) && updated.status === 'PUBLISHED') {
      triggerArticlePush(updated);
    }
    await clearArticleCacheIfPublic(article.status, updated.status);
    return updated;
  } catch (err) {
    if (err.message && (err.message.includes("isIndexed") || err.message.includes("metaTitle") || err.message.includes("Unknown argument") || err.message.includes("Unknown column"))) {
      const fallbackData = { ...sanitizedData };
      delete fallbackData.metaTitle;
      delete fallbackData.metaDescription;
      delete fallbackData.metaKeywords;
      delete fallbackData.canonicalUrl;
      delete fallbackData.isIndexed;
      const updated = await prisma.article.update({
        where: { id },
        data: fallbackData
      });
      if (Boolean(data.sendNotification ?? data.sendPushNotification) && updated.status === 'PUBLISHED') {
        triggerArticlePush(updated);
      }
      await clearArticleCacheIfPublic(article.status, updated.status);
      return updated;
    }
    throw err;
  }
};

/**
 * Editorial Review Action (Admin Only)
 * Action: 'PUBLISH' | 'APPROVE' | 'REQUEST_REVISION' | 'REJECT' | 'UNPUBLISH'
 */
export const reviewArticle = async (id, reviewData, adminUser) => {
  const article = await prisma.article.findFirst({
    where: { id, deletedAt: null }
  });

  if (!article) {
    throw new AppError('Article not found', 404);
  }

  const { action, feedback, category, isLeadStory, isTrending, scheduledPublishAt } = reviewData;
  const upperAction = (action || '').toUpperCase();

  const updatePayload = {
    reviewedAt: new Date(),
    reviewedBy: adminUser?.name || 'Administrator'
  };

  if (category) {
    updatePayload.category = category.toLowerCase().trim();
  }
  if (typeof isLeadStory !== 'undefined') {
    updatePayload.isLeadStory = Boolean(isLeadStory);
  }
  if (typeof isTrending !== 'undefined') {
    updatePayload.isTrending = Boolean(isTrending);
  }

  switch (upperAction) {
    case 'PUBLISH':
      updatePayload.status = 'PUBLISHED';
      updatePayload.publishedAt = new Date();
      updatePayload.scheduledPublishAt = null;
      updatePayload.adminFeedback = null;
      if (!article.verificationStatus || article.verificationStatus === 'UNCHECKED' || article.verificationStatus === 'SINGLE_SOURCE_UNVERIFIED') {
        updatePayload.verificationStatus = 'HUMAN_VERIFIED';
      }
      break;

    case 'SCHEDULE': {
      const targetDate = scheduledPublishAt ? new Date(scheduledPublishAt) : null;
      if (!targetDate || Number.isNaN(targetDate.getTime())) {
        throw new AppError('Valid scheduledPublishAt date/time is required when scheduling an article.', 400);
      }
      updatePayload.status = 'SCHEDULED';
      updatePayload.scheduledPublishAt = targetDate;
      updatePayload.adminFeedback = null;
      if (!article.verificationStatus || article.verificationStatus === 'UNCHECKED' || article.verificationStatus === 'SINGLE_SOURCE_UNVERIFIED') {
        updatePayload.verificationStatus = 'HUMAN_VERIFIED';
      }
      break;
    }

    case 'APPROVE':
      updatePayload.status = 'APPROVED';
      updatePayload.adminFeedback = null;
      if (!article.verificationStatus || article.verificationStatus === 'UNCHECKED' || article.verificationStatus === 'SINGLE_SOURCE_UNVERIFIED') {
        updatePayload.verificationStatus = 'HUMAN_VERIFIED';
      }
      break;

    case 'REQUEST_REVISION':
      if (!feedback || !feedback.trim()) {
        throw new AppError('Feedback note is required when requesting revision from the reporter.', 400);
      }
      updatePayload.status = 'NEEDS_REVISION';
      updatePayload.adminFeedback = feedback.trim();
      break;

    case 'REJECT':
      updatePayload.status = 'REJECTED';
      updatePayload.adminFeedback = feedback ? feedback.trim() : 'Does not meet editorial guidelines.';
      break;

    case 'UNPUBLISH':
      updatePayload.status = 'UNPUBLISHED';
      break;

    default:
      throw new AppError(`Invalid review action. Must be PUBLISH, SCHEDULE, APPROVE, REQUEST_REVISION, REJECT, or UNPUBLISH.`, 400);
  }

  const updated = await prisma.article.update({
    where: { id },
    data: updatePayload,
    include: {
      reporter: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true
        }
      }
    }
  });

  if (Boolean(reviewData.sendNotification ?? reviewData.sendPushNotification) && updated.status === 'PUBLISHED') {
    triggerArticlePush(updated);
  }
  await clearArticleCacheIfPublic(article.status, updated.status);

  return updated;
};

/**
 * Get Editorial Review Queue (Admin Only)
 */
export const getReviewQueue = async (query = {}) => {
  const { page = 1, limit = 20, status = 'PENDING_REVIEW', sourceOrigin = 'ALL' } = query;

  const where = {
    deletedAt: null,
    status: status === 'ALL'
      ? { in: ['PENDING_REVIEW', 'NEEDS_REVISION', 'SCHEDULED', 'APPROVED', 'REJECTED'] }
      : status
  };

  if (sourceOrigin === 'AI') {
    where.isAiAggregated = true;
  } else if (sourceOrigin === 'REPORTER') {
    where.isAiAggregated = false;
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * take;

  const [total, articles, pendingCount, revisionCount, rejectedCount, scheduledCount, aiPendingCount] = await Promise.all([
    prisma.article.count({ where }),
    prisma.article.findMany({
      where,
      skip,
      take,
      orderBy: { submittedAt: 'desc' },
      include: {
        reporter: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            city: true,
            profileImage: true,
            idProofUrl: true
          }
        }
      }
    }),
    prisma.article.count({ where: { deletedAt: null, status: 'PENDING_REVIEW' } }),
    prisma.article.count({ where: { deletedAt: null, status: 'NEEDS_REVISION' } }),
    prisma.article.count({ where: { deletedAt: null, status: 'REJECTED' } }),
    prisma.article.count({ where: { deletedAt: null, status: 'SCHEDULED' } }),
    prisma.article.count({ where: { deletedAt: null, status: 'PENDING_REVIEW', isAiAggregated: true } })
  ]);

  return {
    articles,
    pagination: {
      total,
      page: pageNum,
      limit: take,
      totalPages: Math.ceil(total / take)
    },
    counts: {
      pendingReview: pendingCount,
      needsRevision: revisionCount,
      rejected: rejectedCount,
      scheduled: scheduledCount,
      aiDraftsPending: aiPendingCount,
      total: pendingCount + revisionCount + scheduledCount + rejectedCount
    }
  };
};

export const deleteArticle = async (id, user = null) => {
  const article = await prisma.article.findFirst({
    where: { id, deletedAt: null }
  });

  if (!article) {
    throw new AppError('Article not found', 404);
  }

  if (user && user.role === 'REPORTER') {
    if (article.reporterId !== user.id) {
      throw new AppError('Access denied: You can only delete your own draft articles', 403);
    }
    if (article.status === 'PUBLISHED') {
      throw new AppError('Published articles cannot be deleted by reporters.', 403);
    }
  }

  // Soft Delete: update deletedAt timestamp
  const deleted = await prisma.article.update({
    where: { id },
    data: {
      deletedAt: new Date()
    }
  });
  await clearArticleCacheIfPublic(article.status, null);
  return deleted;
};

export const getHomeArticles = async () => {
  return cacheWrap('articles', 'home:v2', 60, async () => {
    const baseWhere = {
      deletedAt: null,
      status: 'PUBLISHED'
    };

    const defaultCategoryKeys = [
      'entertainment', 'world', 'explainer', 'lifestyle', 'auto', 'tech',
      'education', 'business', 'fashion', 'cricket', 'sports', 'national', 'india'
    ];

    const [activeCats, recentPool] = await Promise.all([
      getAllCategories(false).catch(() => []),
      prisma.article.findMany({
        where: baseWhere,
        take: 150,
        orderBy: { publishedAt: 'desc' },
        select: ARTICLE_CARD_SELECT
      })
    ]);

    const explicitLead =
      recentPool.find((a) => a.isLeadStory) ||
      (recentPool.length >= 150
        ? await prisma.article.findFirst({
            where: { ...baseWhere, isLeadStory: true },
            orderBy: { publishedAt: 'desc' },
            select: ARTICLE_CARD_SELECT
          })
        : null);

    const leadStory = explicitLead || recentPool[0] || null;
    const excludeLeadId = leadStory?.id ? [leadStory.id] : [];

    const subLeads = recentPool
      .filter((art) => !excludeLeadId.includes(art.id))
      .slice(0, 4);

    // 1. Top News (Trending)
    let trendingList = recentPool.filter((a) => a.isTrending).slice(0, 5);
    if (trendingList.length < 5) {
      const trendingIds = new Set(trendingList.map((t) => t.id));
      const poolByViews = [...recentPool]
        .filter((a) => !trendingIds.has(a.id))
        .sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0));
      trendingList = [...trendingList, ...poolByViews.slice(0, 5 - trendingList.length)];
    }

    // 2. Quick Highlights (zero duplicates against lead, subLeads, trending)
    const excludedHighlightIds = new Set([
      ...excludeLeadId,
      ...subLeads.map((s) => s.id),
      ...trendingList.map((t) => t.id)
    ]);

    let quickHighlights = recentPool
      .filter((a) => String(a.tags || '').includes('quick_highlight'))
      .slice(0, 5);
    if (quickHighlights.length < 5) {
      const existingHighlightIds = new Set(quickHighlights.map((q) => q.id));
      const poolByEngagement = [...recentPool]
        .filter((a) => !excludedHighlightIds.has(a.id) && !existingHighlightIds.has(a.id))
        .sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0));
      quickHighlights = [...quickHighlights, ...poolByEngagement.slice(0, 5 - quickHighlights.length)];
    }

    // 3. Bucket all active + default categories (up to 7 items each) from recentPool in memory
    const allCategorySlugs = Array.from(
      new Set([
        ...defaultCategoryKeys,
        ...activeCats.map((c) => String(c.slug || '').toLowerCase().trim()).filter(Boolean)
      ])
    );

    const categories = {};
    for (const slug of allCategorySlugs) {
      categories[slug] = [];
    }

    for (const art of recentPool) {
      const catKey = String(art.category || '').toLowerCase().trim();
      if (!catKey || !categories[catKey]) continue;
      if (categories[catKey].length < 7) {
        categories[catKey].push(art);
      }
    }

    // Backfill only sparse categories if recentPool saturated at 150 rows
    if (recentPool.length >= 150) {
      const sparseCats = allCategorySlugs.filter((slug) => categories[slug].length < 4);
      for (const cat of sparseCats) {
        categories[cat] = await prisma.article.findMany({
          where: { ...baseWhere, category: cat },
          take: 7,
          orderBy: { publishedAt: 'desc' },
          select: ARTICLE_CARD_SELECT
        });
      }
    }

    return {
      leadStory,
      subLeads,
      quickHighlights,
      trending: trendingList,
      categories,
      recentArticles: recentPool.slice(0, 20)
    };
  });
};

/**
 * Lookup minimal article metadata for real-time like read/write operations
 */
const findActiveArticleForLikes = async (idOrSlug) => {
  const article = await prisma.article.findFirst({
    where: {
      OR: [{ id: idOrSlug }, { slug: idOrSlug }],
      deletedAt: null
    },
    select: { id: true, likesCount: true, status: true }
  });

  if (!article) {
    throw new AppError('Article not found', 404);
  }

  return article;
};

/**
 * Lightweight Fetch for Real-Time Likes Count (without altering viewsCount)
 */
export const getArticleLikes = async (idOrSlug) => {
  const article = await findActiveArticleForLikes(idOrSlug);
  return { id: article.id, likesCount: article.likesCount };
};

/**
 * Atomic Increment or Decrement Likes Count for an Article
 */
export const toggleLikeArticle = async (idOrSlug, action = 'like') => {
  const article = await findActiveArticleForLikes(idOrSlug);

  let updated;
  if (action === 'unlike') {
    if (article.likesCount > 0) {
      updated = await prisma.article.update({
        where: { id: article.id },
        data: { likesCount: { decrement: 1 } },
        select: { id: true, likesCount: true }
      });
    } else {
      updated = article;
    }
  } else {
    updated = await prisma.article.update({
      where: { id: article.id },
      data: { likesCount: { increment: 1 } },
      select: { id: true, likesCount: true }
    });
  }

  return { id: updated.id, likesCount: updated.likesCount };
};

/**
 * Aggregated State News Feed: returns active states grouped with up to N latest published articles
 */
export const getStatesFeed = async (query = {}) => {
  const limitPerState = Math.min(10, Math.max(1, parseInt(query.limitPerState, 10) || 5));

  return cacheWrap('articles', `states:${limitPerState}`, 60, async () => {
    const articles = await prisma.article.findMany({
      where: {
        deletedAt: null,
        status: 'PUBLISHED',
        state: { not: null }
      },
      orderBy: { publishedAt: 'desc' },
      select: {
        ...ARTICLE_CARD_SELECT,
        reporter: {
          select: PUBLIC_REPORTER_SELECT
        }
      }
    });

    const grouped = new Map();
    for (const art of articles) {
      const stateSlug = normalizeStateSlug(art.state);
      if (!stateSlug) continue;
      if (!grouped.has(stateSlug)) {
        grouped.set(stateSlug, { total: 0, articles: [] });
      }
      const bucket = grouped.get(stateSlug);
      bucket.total += 1;
      if (bucket.articles.length < limitPerState) {
        bucket.articles.push(art);
      }
    }

    const sections = Array.from(grouped.entries())
      .map(([slug, bucket]) => {
        const meta = getStateMeta(slug);
        return {
          state: slug,
          name: meta?.name || slug,
          hindiName: meta?.hindiName || meta?.name || slug,
          order: meta?.order ?? 999,
          total: bucket.total,
          articles: bucket.articles
        };
      })
      .sort((a, b) => a.order - b.order);

    return {
      sections,
      statesCatalog: INDIAN_STATES
    };
  });
};
