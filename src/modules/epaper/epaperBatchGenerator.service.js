/**
 * E-Paper Multi-Page Automated Batch Generation Engine
 * Iterates through newspaper page blueprints sequentially, pulls verified live news,
 * applies layout geometry, and persists the full multi-page edition in DRAFT status.
 */

import { prisma } from '../../config/db.js';
import { generateFullPageNewspaper, generateUpgradedSlotContent } from './aiAgent.service.js';
import { savePagesBulk, publishIssue, getOrCreatePaperIssue } from './epaper.service.js';
import { getOrCreateAutomationConfig } from './epaperAutomation.service.js';
import { getRealtimeNewsForEpaper, calculateStorySimilarity, getIstDateString } from './realtimeNews.service.js';

// In-memory active generation & morning-publish locks to prevent concurrent duplicate runs
const activeLocks = new Set();
const finalizedMorningRuns = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Execute automated generation for an entire edition based on its page blueprints
 */
export async function executeAutomatedEditionGeneration({
  editionSlug = 'patna-main',
  targetDate = null,
  manualTrigger = false,
  customApiKey = '',
  skipPublish = false
}) {
  const effectiveDate = targetDate || getIstDateString();
  const lockKey = `${editionSlug}_${effectiveDate}`;

  if (activeLocks.has(lockKey)) {
    console.warn(`[BatchGenerator] Generation already in progress for ${lockKey}. Skipping duplicate invocation.`);
    return {
      success: false,
      message: `Generation already actively in progress for ${editionSlug} on ${effectiveDate}.`,
      isDuplicateBlocked: true
    };
  }

  activeLocks.add(lockKey);
  const startTime = Date.now();
  const logEntries = [];

  const addLog = (msg) => {
    const ts = new Date().toISOString().substring(11, 19);
    const line = `[${ts}] ${msg}`;
    logEntries.push(line);
    console.log(`[EpaperAutomation] ${line}`);
  };

  addLog(`Starting automated newspaper generation for "${editionSlug}" (Target Date: ${effectiveDate}, Trigger: ${manualTrigger ? 'Manual' : 'Scheduled'})`);

  let jobLog = null;
  try {
    const config = await getOrCreateAutomationConfig(editionSlug);

    if (!config.isEnabled && !manualTrigger) {
      addLog(`Scheduler is disabled for ${editionSlug}. Aborting.`);
      activeLocks.delete(lockKey);
      return { success: false, message: 'Scheduler is currently disabled.' };
    }

    const activeBlueprints = (config.blueprints || [])
      .filter((bp) => bp.isActive !== false)
      .sort((a, b) => a.pageNumber - b.pageNumber);

    if (activeBlueprints.length === 0) {
      addLog('No active page blueprints found. Aborting.');
      activeLocks.delete(lockKey);
      return { success: false, message: 'No active page blueprints configured.' };
    }

    addLog(`Loaded ${activeBlueprints.length} page blueprint(s). Updating or creating job record...`);

    // Keep 1 clean History row per editionSlug + targetDate while Draft updates across cycles
    const existingDraftLog = await prisma.epaperScheduleJobLog.findFirst({
      where: {
        editionSlug,
        targetDate: effectiveDate,
        status: { notIn: ['PUBLISHED', 'INTERRUPTED', 'FAILED'] }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (existingDraftLog) {
      const mergedLog = existingDraftLog.executionLog
        ? `${existingDraftLog.executionLog}\n\n--- New Generation Run ---\n${logEntries.join('\n')}`
        : logEntries.join('\n');
      logEntries.splice(0, logEntries.length, mergedLog);
      jobLog = await prisma.epaperScheduleJobLog.update({
        where: { id: existingDraftLog.id },
        data: {
          status: 'GENERATING',
          totalPages: activeBlueprints.length,
          pagesGenerated: 0,
          executionLog: mergedLog
        }
      });
    } else {
      jobLog = await prisma.epaperScheduleJobLog.create({
        data: {
          configId: config.id,
          editionSlug,
          targetDate: effectiveDate,
          status: 'GENERATING',
          totalPages: activeBlueprints.length,
          pagesGenerated: 0,
          startedAt: new Date(),
          executionLog: logEntries.join('\n')
        }
      });
    }

    const generatedPages = [];
    const usedEditionHeadlines = [];

    for (let i = 0; i < activeBlueprints.length; i++) {
      const bp = activeBlueprints[i];
      const pageNum = bp.pageNumber || i + 1;
      addLog(`Generating Page ${pageNum}/${activeBlueprints.length}: "${bp.pageTitle}" (Topic: "${bp.targetTopic}", Slots: ${bp.slotCount})...`);

      try {
        const effectivePagePrompt = (bp.targetTopic && bp.targetTopic.trim())
          ? `${bp.pageTitle ? bp.pageTitle + ': ' : ''}${bp.targetTopic}`
          : (bp.pageTitle || 'आज की मुख्य ताज़ा खबरें');

        const pageResult = await generateFullPageNewspaper({
          prompt: effectivePagePrompt,
          pageNumber: pageNum,
          editionCity: config.targetCity || 'पटना',
          slotCount: bp.slotCount,
          date: effectiveDate,
          customApiKey,
          excludeHeadlines: usedEditionHeadlines
        });

        if (pageResult && Array.isArray(pageResult.slots) && pageResult.slots.length > 0) {
          addLog(`  -> Page ${pageNum} successfully generated with ${pageResult.slots.length} verified slots.`);
          for (const sl of pageResult.slots) {
            if (sl.headline) usedEditionHeadlines.push(sl.headline);
            if (sl.sourceHeadline) usedEditionHeadlines.push(sl.sourceHeadline);
          }
          generatedPages.push({
            pageNumber: pageNum,
            title: bp.pageTitle,
            sectionTitle: bp.pageTitle,
            headerType: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
            templateKey: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
            slots: pageResult.slots
          });
        } else {
          addLog(`  -> Warning: Page ${pageNum} returned 0 slots. Building fallback layout.`);
          generatedPages.push({
            pageNumber: pageNum,
            title: bp.pageTitle,
            sectionTitle: bp.pageTitle,
            headerType: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
            templateKey: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
            slots: []
          });
        }
      } catch (pageErr) {
        addLog(`  -> Error generating Page ${pageNum}: ${pageErr.message}. Continuing with next page.`);
        generatedPages.push({
          pageNumber: pageNum,
          title: bp.pageTitle,
          sectionTitle: bp.pageTitle,
          headerType: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
          templateKey: bp.headerType || (pageNum === 1 ? 'grand' : 'folio'),
          slots: []
        });
      }

      // Update progress in job log
      await prisma.epaperScheduleJobLog.update({
        where: { id: jobLog.id },
        data: {
          pagesGenerated: generatedPages.length,
          executionLog: logEntries.join('\n')
        }
      });

      // Rate limit cushion: Pause 4s between LLM generations (skip pause after last page)
      if (i < activeBlueprints.length - 1) {
        addLog(`  -> Pausing 4s for AI token rate-limit cushion...`);
        await sleep(4000);
      }
    }

    addLog(`All ${generatedPages.length} page(s) generated. Saving edition pages to database...`);

    await prisma.epaperScheduleJobLog.update({
      where: { id: jobLog.id },
      data: {
        status: 'SAVING',
        pagesGenerated: generatedPages.length,
        executionLog: logEntries.join('\n')
      }
    });

    // Save entire edition in DRAFT status
    const saveResult = await savePagesBulk(editionSlug, effectiveDate, generatedPages);
    addLog(`Database persistence complete: ${saveResult?.message || 'Success'}`);

    // If autoPublish is explicitly enabled (e.g. non-hybrid), publish immediately.
    // By default (Hybrid Mode), it remains DRAFT awaiting Admin approval!
    let finalStatus = 'AWAITING_APPROVAL';
    if (!skipPublish && config.autoPublish) {
      addLog(`Auto-Publish is ENABLED. Publishing edition immediately...`);
      try {
        await publishIssue(editionSlug, effectiveDate, 'PUBLISHED', generatedPages);
        finalStatus = 'PUBLISHED';
        addLog(`Edition published automatically.`);
      } catch (pubErr) {
        addLog(`Auto-Publish note: ${pubErr.message}`);
      }
    } else if (skipPublish) {
      addLog(`Draft saved and ready; news auto-updates stay active until scheduled publish time.`);
    } else {
      addLog(`Saved as Draft. Ready for Admin review before publishing.`);
    }

    const durationSec = Math.round((Date.now() - startTime) / 1000);
    addLog(`Automation job completed successfully in ${durationSec}s. Final Status: ${finalStatus}`);

    // Update job log to completed status
    await prisma.epaperScheduleJobLog.update({
      where: { id: jobLog.id },
      data: {
        status: finalStatus,
        pagesGenerated: generatedPages.length,
        completedAt: new Date(),
        executionLog: logEntries.join('\n')
      }
    });

    // Update lastCuratedAt timestamp in config
    await prisma.epaperAutomationConfig.update({
      where: { id: config.id },
      data: {
        lastCuratedAt: new Date(),
        updatedAt: new Date()
      }
    });

    activeLocks.delete(lockKey);

    return {
      success: true,
      jobId: jobLog.id,
      editionSlug,
      date: effectiveDate,
      totalPagesGenerated: generatedPages.length,
      status: finalStatus,
      durationSeconds: durationSec,
      pages: generatedPages
    };
  } catch (err) {
    const durationSec = Math.round((Date.now() - startTime) / 1000);
    addLog(`FATAL ERROR during batch generation: ${err.message}`);
    console.error('[BatchGenerator] Error:', err);

    if (jobLog) {
      await prisma.epaperScheduleJobLog.update({
        where: { id: jobLog.id },
        data: {
          status: 'FAILED',
          errorMessage: err.message,
          completedAt: new Date(),
          executionLog: logEntries.join('\n')
        }
      });
    }

    activeLocks.delete(lockKey);

    return {
      success: false,
      message: err.message,
      executionLog: logEntries.join('\n')
    };
  }
}

/**
 * Rolling Multi-Hour Smart Curation Cycle:
 * Runs every N hours (default 2h) to gather current active-cycle high-reach breaking & trending stories
 * and upgrade only lower-importance unlocked slots (never deleting Admin-edited slots or using old dates).
 */
export async function executeRollingCurationCycle({
  editionSlug = 'patna-main',
  targetDate = null,
  manualTrigger = false,
  customApiKey = ''
}) {
  const effectiveDate = targetDate || getIstDateString();
  const lockKey = `${editionSlug}_${effectiveDate}`;

  if (activeLocks.has(lockKey)) {
    return {
      success: false,
      isDuplicateBlocked: true,
      message: `Curation or generation already in progress for ${editionSlug} on ${effectiveDate}.`
    };
  }

  const config = await getOrCreateAutomationConfig(editionSlug);
  const activeBlueprints = (config.blueprints || [])
    .filter((bp) => bp.isActive !== false)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  if (activeBlueprints.length === 0) {
    return { success: false, message: 'No active page blueprints configured.' };
  }

  // Check current PaperIssue draft status before deciding initial fill vs incremental upgrade
  const existingIssue = await prisma.paperIssue.findFirst({
    where: {
      edition: { slug: editionSlug },
      publishDate: new Date(`${effectiveDate}T00:00:00.000Z`),
      deletedAt: null
    },
    include: {
      pages: {
        where: { deletedAt: null },
        orderBy: { pageNumber: 'asc' },
        include: {
          slots: {
            where: { deletedAt: null },
            orderBy: { slotIndex: 'asc' }
          }
        }
      }
    }
  });

  if (existingIssue && existingIssue.status === 'PUBLISHED') {
    await prisma.epaperAutomationConfig.update({
      where: { id: config.id },
      data: { lastCuratedAt: new Date() }
    });
    return {
      success: true,
      skipped: true,
      message: `Edition ${editionSlug} (${effectiveDate}) is already PUBLISHED.`
    };
  }

  const existingTotalSlots = existingIssue
    ? existingIssue.pages.reduce((acc, p) => acc + (p.slots?.length || 0), 0)
    : 0;

  // Round 1 (Draft doesn't exist yet or is empty): build initial full Draft without early publish!
  if (!existingIssue || existingIssue.pages.length < activeBlueprints.length || existingTotalSlots < activeBlueprints.length * 2) {
    return executeAutomatedEditionGeneration({
      editionSlug,
      targetDate: effectiveDate,
      manualTrigger,
      customApiKey,
      skipPublish: true
    });
  }

  // Round 2+: Incremental Rolling Upgrade across all existing pages
  activeLocks.add(lockKey);
  const startTime = Date.now();
  const logEntries = [];
  const addLog = (msg) => {
    const ts = new Date().toISOString().substring(11, 19);
    const line = `[${ts}] ${msg}`;
    logEntries.push(line);
    console.log(`[RollingCuration] ${line}`);
  };

  let jobLog = null;
  let slotsUpgraded = 0;
  let pagesChecked = 0;

  try {
    addLog(`Starting ${config.curationIntervalHours || 2}h Rolling Curation for "${editionSlug}" (Draft Issue: ${effectiveDate})`);

    // Reuse existing non-published History row for the same targetDate so 2-hour updates don't spam duplicate rows
    const existingRunLog = await prisma.epaperScheduleJobLog.findFirst({
      where: {
        editionSlug,
        targetDate: effectiveDate,
        status: { notIn: ['PUBLISHED', 'INTERRUPTED', 'FAILED'] }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (existingRunLog) {
      const mergedLog = existingRunLog.executionLog
        ? `${existingRunLog.executionLog}\n\n--- Rolling 2h Update ---\n${logEntries.join('\n')}`
        : logEntries.join('\n');
      logEntries.splice(0, logEntries.length, mergedLog);
      jobLog = await prisma.epaperScheduleJobLog.update({
        where: { id: existingRunLog.id },
        data: {
          status: 'CURATING',
          totalPages: activeBlueprints.length,
          executionLog: mergedLog
        }
      });
    } else {
      jobLog = await prisma.epaperScheduleJobLog.create({
        data: {
          configId: config.id,
          editionSlug,
          targetDate: effectiveDate,
          status: 'CURATING',
          totalPages: activeBlueprints.length,
          pagesGenerated: 0,
          startedAt: new Date(),
          executionLog: logEntries.join('\n')
        }
      });
    }

    // Collect every existing headline across ALL pages to guarantee zero cross-page duplicates
    const editionHeadlinePool = [];
    for (const pg of existingIssue.pages) {
      for (const sl of pg.slots || []) {
        if (sl.headline) editionHeadlinePool.push(sl.headline);
        if (sl.sourceMetadata) {
          try {
            const meta = JSON.parse(sl.sourceMetadata);
            if (meta?.sourceHeadline) editionHeadlinePool.push(meta.sourceHeadline);
          } catch {}
        }
      }
    }

    for (const bp of activeBlueprints) {
      const targetPage = existingIssue.pages.find((p) => p.pageNumber === bp.pageNumber);
      if (!targetPage) continue;
      pagesChecked += 1;

      const effectivePrompt = (bp.targetTopic && bp.targetTopic.trim())
        ? `${bp.pageTitle ? bp.pageTitle + ': ' : ''}${bp.targetTopic}`
        : (bp.pageTitle || 'आज की मुख्य ताज़ा खबरें');

      // Fetch strictly same-cycle verified stories ranked by Market Trend + Reach
      const freshStories = await getRealtimeNewsForEpaper({
        topic: effectivePrompt,
        customQuery: effectivePrompt,
        editionCity: config.targetCity || 'पटना',
        targetDate: effectiveDate,
        limit: Math.max(12, bp.slotCount * 2)
      });

      const nonDupCandidates = freshStories.filter((cand) =>
        cand?.headline &&
        !editionHeadlinePool.some((existingTitle) => calculateStorySimilarity(existingTitle, cand.headline) >= 0.35)
      );

      if (nonDupCandidates.length === 0) {
        addLog(`  -> Page ${bp.pageNumber} (${bp.pageTitle}): All current trending topics already covered.`);
        continue;
      }

      // Inspect unlocked, non-ad slots sorted by lowest importanceScore first (and higher slotIndex first on tie)
      const replaceableSlots = (targetPage.slots || [])
        .filter((s) => !s.isAd && !s.isLockedByAdmin)
        .sort((a, b) => {
          const scoreDiff = (a.importanceScore ?? 50) - (b.importanceScore ?? 50);
          if (scoreDiff !== 0) return scoreDiff;
          return (b.slotIndex || 0) - (a.slotIndex || 0);
        });

      let candCursor = 0;
      let pageSwaps = 0;
      const MAX_SWAPS_PER_PAGE_PER_CYCLE = 2;

      for (const weakSlot of replaceableSlots) {
        if (pageSwaps >= MAX_SWAPS_PER_PAGE_PER_CYCLE) break;
        if (candCursor >= nonDupCandidates.length) break;

        const candidate = nonDupCandidates[candCursor];
        const candScore = Number(candidate.importanceScore) || 50;
        const weakScore = Number(weakSlot.importanceScore ?? 50);

        // Upgrade only when new story clearly outranks the weak slot (+8 margin avoids flip-flopping)
        if (candScore < weakScore + 8) break;

        candCursor += 1;

        try {
          const upgraded = await generateUpgradedSlotContent({
            wireItem: candidate,
            slotGeometry: {
              pageNumber: bp.pageNumber,
              slotNumber: weakSlot.slotIndex,
              x: weakSlot.x,
              y: weakSlot.y,
              width: weakSlot.width,
              height: weakSlot.height,
              headlineFontSize: weakSlot.headlineFontSize || 23,
              subHeadlineFontSize: weakSlot.subHeadlineFontSize || 19,
              summaryFontSize: weakSlot.bodyFontSize || 15,
              imageAlignment: weakSlot.imageAlign === 'RIGHT' ? 'Right' : weakSlot.imageAlign === 'CENTER' ? 'Center Wrap' : 'Left',
              imageVertAlign: 'top',
              imageWidth: weakSlot.imageWidth || 180,
              imageHeight: weakSlot.imageHeight || 135,
              columnsCount: weakSlot.columnCount || 1
            },
            topic: bp.targetTopic,
            editionCity: config.targetCity || 'पटना',
            effectiveDate,
            customApiKey
          });

          if (upgraded && upgraded.headline) {
            await prisma.paperSlot.update({
              where: { id: weakSlot.id },
              data: {
                headline: upgraded.headline,
                subHeadline: upgraded.subHeadline || '',
                categoryTag: upgraded.categoryBadge || weakSlot.categoryTag || '',
                contentText: upgraded.contentText || upgraded.summary || '',
                importanceScore: candScore,
                sourceMetadata: upgraded.sourceMetadata || JSON.stringify({
                  sourceHeadline: candidate.headline,
                  sourcePublisher: candidate.source,
                  sourcePubDate: candidate.pubDate,
                  importanceScore: candScore,
                  marketBuzzCount: candidate.marketBuzzCount || 1,
                  trendMatched: candidate.trendMatched || ''
                })
              }
            });

            editionHeadlinePool.push(upgraded.headline, candidate.headline);
            slotsUpgraded += 1;
            pageSwaps += 1;
            addLog(`  -> Page ${bp.pageNumber} Slot ${weakSlot.slotIndex} UPGRADED (Score ${weakScore} -> ${candScore}, Buzz=${candidate.marketBuzzCount || 1}${candidate.trendMatched ? `, Trend="${candidate.trendMatched}"` : ''}): ${upgraded.headline}`);
          }
        } catch (slotErr) {
          addLog(`  -> Page ${bp.pageNumber} Slot ${weakSlot.slotIndex} upgrade note: ${slotErr.message}`);
        }
      }

      await prisma.epaperScheduleJobLog.update({
        where: { id: jobLog.id },
        data: { pagesGenerated: pagesChecked }
      });
    }

    const durationSec = Math.round((Date.now() - startTime) / 1000);
    addLog(`Rolling Curation Cycle complete in ${durationSec}s. Upgraded ${slotsUpgraded} slot(s) across ${pagesChecked} page(s).`);

    await prisma.epaperScheduleJobLog.update({
      where: { id: jobLog.id },
      data: {
        status: 'AWAITING_APPROVAL',
        pagesGenerated: pagesChecked,
        completedAt: new Date(),
        executionLog: logEntries.join('\n')
      }
    });

    await prisma.epaperAutomationConfig.update({
      where: { id: config.id },
      data: {
        lastCuratedAt: new Date(),
        updatedAt: new Date()
      }
    });

    activeLocks.delete(lockKey);

    return {
      success: true,
      mode: 'ROLLING_CURATION',
      jobId: jobLog.id,
      editionSlug,
      date: effectiveDate,
      pagesChecked,
      slotsUpgraded,
      durationSeconds: durationSec
    };
  } catch (err) {
    addLog(`Rolling Curation Error: ${err.message}`);
    if (jobLog) {
      await prisma.epaperScheduleJobLog.update({
        where: { id: jobLog.id },
        data: {
          status: 'FAILED',
          errorMessage: err.message,
          completedAt: new Date(),
          executionLog: logEntries.join('\n')
        }
      }).catch(() => {});
    }
    activeLocks.delete(lockKey);
    return { success: false, message: err.message };
  }
}

/**
 * Morning Publish Gate:
 * Runs at Admin's configured morning publish time (scheduleTime).
 * Does one final fresh breaking check on the Draft, then publishes if autoPublish is enabled.
 */
export async function finalizeMorningEditionPublish({
  editionSlug = 'patna-main',
  targetDate = null
}) {
  const effectiveDate = targetDate || getIstDateString();
  const morningKey = `${editionSlug}_${effectiveDate}`;
  if (finalizedMorningRuns.has(morningKey)) {
    return { success: true, alreadyTriggered: true, editionSlug, targetDate: effectiveDate };
  }
  finalizedMorningRuns.add(morningKey);

  try {
    const config = await getOrCreateAutomationConfig(editionSlug);
    const { issue } = await getOrCreatePaperIssue(editionSlug, effectiveDate);

    if (issue.status === 'PUBLISHED') {
      return { success: true, alreadyPublished: true, editionSlug, targetDate: effectiveDate };
    }

    // Run final rolling check (or full generation if draft was empty) with skipPublish=true
    await executeRollingCurationCycle({ editionSlug, targetDate: effectiveDate, manualTrigger: false });

    if (!config.autoPublish) {
      return {
        success: true,
        published: false,
        status: 'AWAITING_APPROVAL',
        editionSlug,
        targetDate: effectiveDate
      };
    }

    const pubResult = await publishIssue(editionSlug, effectiveDate, 'PUBLISHED');
    await prisma.epaperScheduleJobLog.create({
      data: {
        configId: config.id,
        editionSlug,
        targetDate: effectiveDate,
        status: 'PUBLISHED',
        totalPages: config.blueprints?.length || 8,
        pagesGenerated: config.blueprints?.length || 8,
        startedAt: new Date(),
        completedAt: new Date(),
        executionLog: `[${new Date().toISOString().substring(11, 19)}] Scheduled Auto-Publish completed for ${editionSlug} (${effectiveDate}).`
      }
    });

    return {
      success: true,
      published: true,
      status: 'PUBLISHED',
      editionSlug,
      targetDate: effectiveDate,
      pdfUrl: pubResult?.pdfUrl || null
    };
  } catch (err) {
    finalizedMorningRuns.delete(morningKey);
    throw err;
  }
}

