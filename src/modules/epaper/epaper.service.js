import { prisma } from '../../config/db.js';
import { AppError } from '../../utils/appError.js';
import { cacheWrap, invalidateCacheNamespace } from '../../config/cache.js';
import { generateIssuePdf } from './puppeteer.service.js';
import { broadcastPushNotification } from '../push/push.service.js';

/**
 * Helper: Find or create PaperIssue for edition & date
 * Auto-creates Edition if it doesn't exist yet!
 */
export const getOrCreatePaperIssue = async (editionSlug, dateString) => {
  const cleanSlug = (editionSlug || 'patna-main').toLowerCase().trim();

  let edition = await prisma.edition.findFirst({
    where: {
      OR: [
        { slug: cleanSlug },
        { slug: { contains: cleanSlug } },
        { name: { contains: cleanSlug } }
      ],
      deletedAt: null
    }
  });

  if (!edition) {
    const formattedName = cleanSlug
      .split('-')
      .map(s => s.charAt(0).toUpperCase() + s.slice(1))
      .join(' ');

    edition = await prisma.edition.create({
      data: {
        name: formattedName,
        city: formattedName.replace('Edition', '').trim(),
        slug: cleanSlug,
        code: cleanSlug.toUpperCase().replace(/-/g, '_'),
        isActive: true
      }
    });
  }

  // UTC Safe Day-Range Boundaries (00:00:00.000 to 23:59:59.999)
  const dClean = (dateString || new Date().toISOString()).split('T')[0];
  const [y, m, d] = dClean.split('-').map(Number);
  const startOfDay = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0, 0));
  const endOfDay = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 23, 59, 59, 999));

  let issue = await prisma.paperIssue.findFirst({
    where: {
      editionId: edition.id,
      publishDate: {
        gte: startOfDay,
        lte: endOfDay
      },
      deletedAt: null
    }
  });

  if (!issue) {
    issue = await prisma.paperIssue.create({
      data: {
        editionId: edition.id,
        publishDate: startOfDay,
        status: 'DRAFT',
        totalPages: 1,
        pages: {
          create: [
            {
              pageNumber: 1,
              title: 'Lead Cover',
              templateKey: 'layout_1'
            }
          ]
        }
      }
    });
  }

  return { issue, edition };
};

/**
 * Public Reader API: Get Single Broadsheet Page (Zero Lag)
 */
/**
 * Helper: Enrich PaperPage with Dynamic Header Configuration (GRAND / FOLIO / NONE & Section Title)
 */
export const enrichPageHeader = (page) => {
  if (!page) return page;
  const pageNum = Number(page.pageNumber || 1);
  let headerType = pageNum === 1 ? 'GRAND' : 'FOLIO';
  let headerHeight = pageNum === 1 ? 120 : 42;

  if (page.templateKey) {
    const tKey = String(page.templateKey).toLowerCase();
    if (tKey.includes('none')) {
      headerType = 'NONE';
      headerHeight = 0;
    } else if (tKey.includes('grand')) {
      headerType = 'GRAND';
      headerHeight = 120;
    } else if (tKey.includes('folio')) {
      headerType = 'FOLIO';
      headerHeight = 42;
    }
    const match = page.templateKey.match(/:\s*(\d+)/);
    if (match) {
      headerHeight = parseInt(match[1], 10);
    }
  }

  const sectionTitle = (page.title && page.title !== 'Lead Cover' && page.title !== `Page ${pageNum}` && page.title !== 'City News')
    ? page.title
    : (pageNum === 1 ? 'मुख्य पृष्ठ' : 'सिटी संस्करण');

  return {
    ...page,
    headerType,
    headerHeight,
    sectionTitle
  };
};

export const getReaderPage = async (editionSlug, dateString, pageNo = 1) => {
  const cleanSlug = (editionSlug || 'patna-main').toLowerCase().trim();
  const dClean = (dateString || new Date().toISOString()).split('T')[0];
  const pNo = Number(pageNo || 1);

  return cacheWrap('epaper', `reader:${cleanSlug}:${dClean}:${pNo}`, 60, async () => {
    const { issue, edition } = await getOrCreatePaperIssue(editionSlug, dateString);

    const page = await prisma.paperPage.findFirst({
      where: {
        paperIssueId: issue.id,
        pageNumber: pNo,
        deletedAt: null
      },
      include: {
        slots: {
          where: { deletedAt: null },
          orderBy: { slotIndex: 'asc' }
        }
      }
    });

    return {
      edition: {
        id: edition.id,
        name: edition.name,
        city: edition.city,
        slug: edition.slug
      },
      issue: {
        id: issue.id,
        publishDate: issue.publishDate,
        status: issue.status,
        broadsheetPdfUrl: issue.broadsheetPdfUrl,
        totalPages: issue.totalPages
      },
      page: enrichPageHeader(page) || null
    };
  });
};

/**
 * Get Issue Details & Pages Thumbnails List
 */
export const getIssueDetails = async (editionSlug, dateString) => {
  const cleanSlug = (editionSlug || 'patna-main').toLowerCase().trim();
  const dClean = (dateString || new Date().toISOString()).split('T')[0];

  return cacheWrap('epaper', `issue:${cleanSlug}:${dClean}`, 45, async () => {
    const { issue, edition } = await getOrCreatePaperIssue(editionSlug, dateString);

    const pages = await prisma.paperPage.findMany({
      where: { paperIssueId: issue.id, deletedAt: null },
      orderBy: { pageNumber: 'asc' },
      include: {
        slots: {
          where: { deletedAt: null },
          orderBy: { slotIndex: 'asc' }
        }
      }
    });

    return {
      edition,
      issue: {
        id: issue.id,
        publishDate: issue.publishDate,
        status: issue.status,
        broadsheetPdfUrl: issue.broadsheetPdfUrl,
        totalPages: pages.length
      },
      pages: pages.map(enrichPageHeader)
    };
  });
};

/**
 * Admin API: Save / Edit Broadsheet Slot Content & Geometry
 */
export const saveSlot = async (slotData) => {
  const {
    editionSlug,
    publishDate,
    pageNumber,
    slotIndex,
    x,
    y,
    width,
    height,
    headline,
    subHeadline,
    categoryTag,
    contentText,
    imageUrl,
    imageAlign,
    imageWidth,
    imageHeight,
    imgPxX,
    imgPxY,
    headlineFontSize,
    subHeadlineFontSize,
    bodyFontSize,
    headlineColor,
    subHeadlineColor,
    bodyTextColor,
    colSpan,
    rowSpan,
    forceRowBreak,
    isAd
  } = slotData;

  const { issue } = await getOrCreatePaperIssue(editionSlug, publishDate);

  let page = await prisma.paperPage.findFirst({
    where: {
      paperIssueId: issue.id,
      pageNumber: Number(pageNumber || 1)
    }
  });

  if (!page) {
    page = await prisma.paperPage.create({
      data: {
        paperIssueId: issue.id,
        pageNumber: Number(pageNumber || 1),
        title: `Page ${pageNumber || 1}`,
        templateKey: 'layout_1'
      }
    });
  }

  let slot = await prisma.paperSlot.findFirst({
    where: {
      pageId: page.id,
      slotIndex: Number(slotIndex),
      deletedAt: null
    }
  });

  const payload = {
    pageId: page.id,
    slotIndex: Number(slotIndex),
    x: x !== undefined ? Number(x) : 16,
    y: y !== undefined ? Number(y) : 115,
    width: width !== undefined ? Number(width) : 400,
    height: height !== undefined ? Number(height) : 250,
    headline: headline || '',
    subHeadline: subHeadline || '',
    categoryTag: categoryTag || '',
    contentText: contentText || '',
    imageUrl: imageUrl || '',
    imageAlign: imageAlign || 'LEFT',
    imageWidth: imageWidth !== undefined && imageWidth !== null ? Number(imageWidth) : null,
    imageHeight: imageHeight !== undefined && imageHeight !== null ? Number(imageHeight) : null,
    imgPxX: imgPxX !== undefined && imgPxX !== null ? Number(imgPxX) : null,
    imgPxY: imgPxY !== undefined && imgPxY !== null ? Number(imgPxY) : null,
    headlineFontSize: headlineFontSize !== undefined && headlineFontSize !== null ? Number(headlineFontSize) : 22,
    subHeadlineFontSize: subHeadlineFontSize !== undefined && subHeadlineFontSize !== null ? Number(subHeadlineFontSize) : 18,
    bodyFontSize: slotData.summaryFontSize !== undefined && slotData.summaryFontSize !== null ? Number(slotData.summaryFontSize) : (bodyFontSize !== undefined && bodyFontSize !== null ? Number(bodyFontSize) : 14),
    headlineColor: headlineColor || '#111827',
    subHeadlineColor: subHeadlineColor || '#ba1228',
    bodyTextColor: bodyTextColor || '#1f2937',
    colSpan: colSpan !== undefined ? Number(colSpan) : 8,
    rowSpan: rowSpan || 'auto',
    forceRowBreak: Boolean(forceRowBreak),
    isAd: Boolean(isAd),
    columnCount: slotData.columnCount || slotData.columnsCount || 1,
    showColumnDividers: Boolean(slotData.showColumnDividers || slotData.showColumnDivider),
    subStories: slotData.computedSections ? JSON.stringify(slotData.computedSections) : (slotData.subStories || null),
    highlightBox: slotData.highlightBox || null,
    photoCaption: slotData.photoCaption || null,
    kickerTag: slotData.kickerTag || slotData.jumpTag || null,
    isLockedByAdmin: slotData.isLockedByAdmin !== undefined ? Boolean(slotData.isLockedByAdmin) : true,
    ...(slotData.importanceScore !== undefined ? { importanceScore: Number(slotData.importanceScore) || 50 } : {}),
    ...(slotData.sourceMetadata !== undefined ? {
      sourceMetadata: typeof slotData.sourceMetadata === 'string'
        ? slotData.sourceMetadata
        : JSON.stringify(slotData.sourceMetadata)
    } : {})
  };

  if (slot) {
    slot = await prisma.paperSlot.update({
      where: { id: slot.id },
      data: payload
    });
  } else {
    slot = await prisma.paperSlot.create({
      data: payload
    });
  }

  await invalidateCacheNamespace('epaper');
  return slot;
};

/**
 * Admin API: Publish Issue & Status Update
 */
export const publishIssue = async (editionSlug, dateString, status = 'PUBLISHED', pages = null) => {
  const { issue, edition } = await getOrCreatePaperIssue(editionSlug, dateString);

  // Persist all pages & slots to database so Reader & PDF have 100% exact synced content
  if (Array.isArray(pages) && pages.length > 0) {
    try {
      await savePagesBulk(editionSlug, dateString, pages);
    } catch (saveErr) {
      console.warn('savePagesBulk during publish error:', saveErr.message);
    }
  }


  let pdfResult = null;
  try {
    pdfResult = await generateIssuePdfService({
      editionSlug: edition.slug,
      editionName: edition.name,
      publishDate: dateString,
      pages: pages ? pages.map(enrichPageHeader) : undefined
    });
  } catch (pdfErr) {
    console.warn('⚠️ PDF Generation background note:', pdfErr.message);
  }

  const updatedIssue = await prisma.paperIssue.update({
    where: { id: issue.id },
    data: {
      status: status || 'PUBLISHED',
      ...(pdfResult?.pdfUrl ? { broadsheetPdfUrl: pdfResult.pdfUrl } : {})
    }
  });

  if ((status || 'PUBLISHED') === 'PUBLISHED') {
    try {
      broadcastPushNotification({
        title: `📰 आज का ई-पेपर तैयार है! (${edition.name || 'ई-पेपर'})`,
        body: `${dateString} का ताज़ा ई-पेपर संस्करण अब उपलब्ध है। अभी पूरा अख़बार डिजिटल पढ़ें।`,
        url: `/epaper?edition=${edition.slug}&date=${dateString}`,
        tag: `epaper-${edition.slug}-${dateString}`
      }).catch(err => console.warn('[PushNotification] E-paper push error:', err.message));
    } catch (e) {
      console.warn('[PushNotification] E-paper notification error:', e.message);
    }
  }

  await invalidateCacheNamespace('epaper');

  return {
    message: `Paper status updated to ${status}`,
    isAlreadyPublished: false,
    issue: updatedIssue,
    pdfUrl: updatedIssue.broadsheetPdfUrl || pdfResult?.pdfUrl
  };
};

export const publishPaper = publishIssue;

/**
 * Admin API: Add New Page
 */
export const addPage = async (editionSlug, dateString, pageNumber, title, templateKey, headerType, headerHeight, sectionTitle) => {
  const { issue } = await getOrCreatePaperIssue(editionSlug, dateString);

  let page = await prisma.paperPage.findFirst({
    where: {
      paperIssueId: issue.id,
      pageNumber: Number(pageNumber)
    }
  });

  if (!page) {
    page = await prisma.paperPage.create({
      data: {
        paperIssueId: issue.id,
        pageNumber: Number(pageNumber),
        title: title || `Page ${pageNumber}`,
        templateKey: templateKey || 'layout_1'
      }
    });

    await prisma.paperIssue.update({
      where: { id: issue.id },
      data: { totalPages: { increment: 1 } }
    });
  }

  await invalidateCacheNamespace('epaper');
  return page;
};

/**
 * Generate High-Resolution Broadsheet PDF & Page Canvas Screenshots via Puppeteer
 */
export const generateIssuePdfService = async (params) => {
  const editionSlug = typeof params === 'object' ? params.editionSlug : params;
  const dateString = typeof params === 'object' ? params.publishDate : arguments[1];
  const incomingPages = typeof params === 'object' ? params.pages : arguments[2];

  const { issue, edition } = await getOrCreatePaperIssue(editionSlug, dateString);

  if (Array.isArray(incomingPages) && incomingPages.length > 0) {
    try {
      await savePagesBulk(editionSlug, dateString, incomingPages);
    } catch (saveErr) {
      console.warn('savePagesBulk in generateIssuePdfService note:', saveErr.message);
    }
  }

  let pages = incomingPages;
  if (!pages || !Array.isArray(pages) || pages.length === 0) {
    pages = await prisma.paperPage.findMany({
      where: { paperIssueId: issue.id, deletedAt: null },
      orderBy: { pageNumber: 'asc' },
      include: {
        slots: {
          where: { deletedAt: null },
          orderBy: { slotIndex: 'asc' }
        }
      }
    });
  }

  const cleanEditionTitle = (typeof params === 'object' && params.editionTitle && !params.editionTitle.includes('?'))
      ? params.editionTitle
      : (edition.title || '\u0905\u092a\u0928\u093e \u092a\u091f\u0928\u093e');
    const cleanEditionCity = (typeof params === 'object' && params.editionCity && !params.editionCity.includes('?'))
      ? params.editionCity
      : (edition.city || '\u092a\u091f\u0928\u093e');

    const pdfResult = await generateIssuePdf({
      editionSlug: edition.slug,
      editionName: (typeof params === 'object' && params.editionName) || edition.name,
      editionTitle: cleanEditionTitle,
      editionCity: cleanEditionCity,
      editionState: (typeof params === 'object' && params.editionState && !params.editionState.includes('?')) ? params.editionState : '\u092c\u093f\u0939\u093e\u0930',
      publishDate: dateString,
      pages
    });

  // Save generated pageImage URLs on PaperPage records in database!
  if (Array.isArray(pdfResult.pageImages)) {
    for (const pImg of pdfResult.pageImages) {
      await prisma.paperPage.updateMany({
        where: {
          paperIssueId: issue.id,
          pageNumber: Number(pImg.pageNumber),
          deletedAt: null
        },
        data: {
          pageImage: pImg.pageImage
        }
      });
    }
  }

  const updatedIssue = await prisma.paperIssue.update({
    where: { id: issue.id },
    data: {
      broadsheetPdfUrl: (pdfResult.pdfUrl || pdfResult.publicUrl || pdfResult.latestPdfUrl),
      status: 'PUBLISHED',
      totalPages: pages.length
    }
  });

  await invalidateCacheNamespace('epaper');

  return {
    message: 'Broadsheet PDF & Page Canvas Images generated successfully',
    pdfUrl: (pdfResult.pdfUrl || pdfResult.publicUrl || pdfResult.latestPdfUrl),
    pageImages: pdfResult.pageImages,
    issue: updatedIssue
  };
};

/**
 * Admin API: Save All Pages & Slots in 1 Bulk Operation
 */
export const savePagesBulk = async (editionSlug, dateString, pages, options = {}) => {
  const allowPagePruning = Boolean(options?.allowPagePruning || options?.clearExtraPages);
  const { issue } = await getOrCreatePaperIssue(editionSlug, dateString);

  if (!Array.isArray(pages)) {
    return { message: 'Invalid pages array' };
  }

  for (const pg of pages) {
    const pageNum = Number(pg.pageNumber || 1);
    let page = await prisma.paperPage.findFirst({
      where: {
        paperIssueId: issue.id,
        pageNumber: pageNum
      }
    });

    const resolvedTemplateKey = pg.headerType
      ? `${String(pg.headerType).toLowerCase()}${pg.headerHeight ? `:${pg.headerHeight}` : ''}`
      : (pg.templateKey || (pageNum === 1 ? 'grand' : 'folio'));

    const resolvedTitle = pg.sectionTitle || pg.title || (pageNum === 1 ? 'मुख्य पृष्ठ' : 'सिटी संस्करण');

    if (!page) {
      page = await prisma.paperPage.create({
        data: {
          paperIssueId: issue.id,
          pageNumber: pageNum,
          title: resolvedTitle,
          templateKey: resolvedTemplateKey
        }
      });
    } else {
      page = await prisma.paperPage.update({
        where: { id: page.id },
        data: {
          deletedAt: null,
          title: resolvedTitle,
          templateKey: resolvedTemplateKey
        }
      });
    }

    // Clean old slots for this page before saving fresh slots stack
    // SAFETY: Only replace slots if pg.slots has items or pg.clearAllSlots is explicitly true.
    if (Array.isArray(pg.slots) && pg.slots.length > 0) {
      await prisma.paperSlot.updateMany({
        where: { pageId: page.id, deletedAt: null },
        data: { deletedAt: new Date() }
      });
      for (let i = 0; i < pg.slots.length; i++) {
        const s = pg.slots[i];
        const slotIdx = Number(s.slotNumber || (i + 1));

        const payload = {
          pageId: page.id,
          slotIndex: slotIdx,
          x: s.x !== undefined ? Number(s.x) : 16,
          y: s.y !== undefined ? Number(s.y) : 115,
          width: s.width !== undefined ? Number(s.width) : 400,
          height: s.height !== undefined ? Number(s.height) : 250,
          headline: s.headline || '',
          subHeadline: s.subHeadline || '',
          categoryTag: s.categoryBadge || s.categoryTag || '',
          contentText: s.summary || s.contentText || '',
          imageUrl: s.imageUrl || '',
          imageAlign: s.imageAlignment === 'Right' ? 'RIGHT' : s.imageAlignment === 'Center Wrap' ? 'CENTER' : (s.imageAlign || 'LEFT'),
          imageWidth: s.imageWidth !== undefined && s.imageWidth !== null ? Number(s.imageWidth) : null,
          imageHeight: s.imageHeight !== undefined && s.imageHeight !== null ? Number(s.imageHeight) : null,
          imgPxX: s.imgPxX !== undefined && s.imgPxX !== null ? Number(s.imgPxX) : null,
          imgPxY: s.imgPxY !== undefined && s.imgPxY !== null ? Number(s.imgPxY) : null,
          headlineFontSize: s.headlineFontSize !== undefined && s.headlineFontSize !== null ? Number(s.headlineFontSize) : 23,
          subHeadlineFontSize: s.subHeadlineFontSize !== undefined && s.subHeadlineFontSize !== null ? Number(s.subHeadlineFontSize) : 19,
          bodyFontSize: s.summaryFontSize !== undefined && s.summaryFontSize !== null ? Number(s.summaryFontSize) : (s.bodyFontSize !== undefined && s.bodyFontSize !== null ? Number(s.bodyFontSize) : 15),
          headlineColor: s.headlineColor || '#111827',
          subHeadlineColor: s.subHeadlineColor || '#ba1228',
          bodyTextColor: s.bodyTextColor || s.summaryColor || '#1f2937',
          colSpan: s.colSpan !== undefined && s.colSpan !== null ? Number(s.colSpan) : 8,
          rowSpan: s.rowSpan || 'auto',
          forceRowBreak: Boolean(s.forceRowBreak),
          isAd: Boolean(s.isAd),
          columnCount: s.columnsCount || s.columnCount || 1,
          showColumnDividers: Boolean(s.showColumnDivider || s.showColumnDividers),
          subStories: s.computedSections ? JSON.stringify(s.computedSections) : (s.subStories || null),
          highlightBox: s.highlightBox || null,
          photoCaption: s.photoCaption || null,
          kickerTag: s.kickerTag || s.jumpTag || null,
          importanceScore: s.importanceScore !== undefined ? (Number(s.importanceScore) || 50) : 50,
          isLockedByAdmin: Boolean(s.isLockedByAdmin),
          sourceMetadata: typeof s.sourceMetadata === 'string'
            ? s.sourceMetadata
            : (s.sourceMetadata ? JSON.stringify(s.sourceMetadata) : null)
        };

        await prisma.paperSlot.create({
          data: payload
        });
      }
    } else if (pg.clearAllSlots === true || (Array.isArray(pg.slots) && pg.slots.length === 0)) {
      await prisma.paperSlot.updateMany({
        where: { pageId: page.id, deletedAt: null },
        data: { deletedAt: new Date() }
      });
    }
  }

  // Soft-delete extra pages beyond pages.length ONLY if explicitly requested (prevents accidental pruning from partial canvas saves)
  if (allowPagePruning) {
    const extraPages = await prisma.paperPage.findMany({
      where: {
        paperIssueId: issue.id,
        pageNumber: { gt: pages.length },
        deletedAt: null
      },
      select: { id: true }
    });
    if (extraPages.length > 0) {
      const extraIds = extraPages.map(p => p.id);
      await prisma.paperSlot.updateMany({
        where: { pageId: { in: extraIds }, deletedAt: null },
        data: { deletedAt: new Date() }
      });
      await prisma.paperPage.updateMany({
        where: { id: { in: extraIds } },
        data: { deletedAt: new Date() }
      });
    }
  }

  await prisma.paperIssue.update({
    where: { id: issue.id },
    data: { totalPages: pages.length }
  });

  await invalidateCacheNamespace('epaper');

  return {
    message: `Saved ${pages.length} page(s) successfully`
  };
};

/**
 * 1. Get Nested States with Active Editions (For Public Reader Mega-Menu)
 */
export const getStatesWithEditions = async () => {
  return cacheWrap('epaper', 'states-editions', 120, async () => {
    const states = await prisma.state.findMany({
      where: { active: true },
      orderBy: { order: 'asc' },
      select: {
        id: true,
        name: true,
        slug: true,
        order: true,
        editions: {
          where: { isActive: true, deletedAt: null },
          orderBy: { order: 'asc' },
          select: {
            id: true,
            name: true,
            city: true,
            title: true,
            tag: true,
            slug: true,
            order: true
          }
        }
      }
    });
    return states;
  });
};

/**
 * 2. Get Flat Active Editions List with State Info (For Admin Studio Dropdown)
 */
export const getFlatEditions = async () => {
  return cacheWrap('epaper', 'flat-editions', 120, async () => {
    const editions = await prisma.edition.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: { order: 'asc' },
      select: {
        id: true,
        name: true,
        city: true,
        title: true,
        tag: true,
        slug: true,
        order: true,
        state: {
          select: {
            id: true,
            name: true,
            slug: true
          }
        }
      }
    });
    return editions;
  });
};

/**
 * 3. Get Available Published Archive Dates for an Edition (LiveHindustan Standard)
 */
export const getArchiveDates = async (editionSlug, limitDays = 30) => {
  const cleanSlug = (editionSlug || 'patna-main').toLowerCase().trim();
  const daysNum = Number(limitDays || 30);

  return cacheWrap('epaper', `archives:${cleanSlug}:${daysNum}`, 60, async () => {
    const edition = await prisma.edition.findFirst({
      where: {
        OR: [
          { slug: cleanSlug },
          { slug: { contains: cleanSlug } }
        ],
        deletedAt: null
      }
    });

    if (!edition) {
      return [];
    }

    const pastDateLimit = new Date();
    pastDateLimit.setDate(pastDateLimit.getDate() - daysNum);
    pastDateLimit.setUTCHours(0, 0, 0, 0);

    const issues = await prisma.paperIssue.findMany({
      where: {
        editionId: edition.id,
        deletedAt: null,
        publishDate: {
          gte: pastDateLimit
        },
        OR: [
          { status: 'PUBLISHED' },
          { broadsheetPdfUrl: { not: null } }
        ]
      },
      orderBy: {
        publishDate: 'desc'
      },
      select: {
        id: true,
        publishDate: true,
        status: true,
        broadsheetPdfUrl: true,
        totalPages: true
      }
    });

    const datesSet = new Set();
    const result = [];

    for (const item of issues) {
      const dStr = item.publishDate.toISOString().split('T')[0];
      if (!datesSet.has(dStr)) {
        datesSet.add(dStr);
        result.push({
          date: dStr,
          pdfUrl: item.broadsheetPdfUrl,
          totalPages: item.totalPages,
          status: item.status
        });
      }
    }

    return result;
  });
};

export default {
  getReaderPage,
  getIssueDetails,
  saveSlot,
  publishIssue,
  publishPaper,
  addPage,
  generateIssuePdfService,
  savePagesBulk,
  getStatesWithEditions,
  getFlatEditions,
  getArchiveDates
};
