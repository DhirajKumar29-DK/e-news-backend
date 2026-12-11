/**
 * E-Paper Automated Daily Scheduler Service
 * Monitors publication schedules in Asia/Kolkata timezone, triggers automated multi-page
 * newspaper generation at the set time, and automatically recovers missed runs after server restarts.
 */

import { prisma } from '../../config/db.js';
import {
  executeAutomatedEditionGeneration,
  executeRollingCurationCycle,
  finalizeMorningEditionPublish
} from './epaperBatchGenerator.service.js';
import { getIstDateString } from './realtimeNews.service.js';

let schedulerInterval = null;
let isChecking = false;

/**
 * Get current time & date formatted in Asia/Kolkata timezone
 */
export function getCurrentIndiaDateTime() {
  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit'
  }); // e.g. "05:00", "23:59"

  const dateStr = now.toLocaleDateString('en-CA', {
    timeZone: 'Asia/Kolkata'
  }); // e.g. "2026-11-03" (YYYY-MM-DD)

  return { timeStr, dateStr };
}

/**
 * Determine the intended issue date for a given schedule configuration:
 * - Night schedules (>= 18:00, e.g. 23:59) triggered in the evening/night target TOMORROW'S edition.
 * - Otherwise, targets TODAY'S edition.
 */
export function getTargetDateForEdition(scheduleTime = '05:00') {
  const now = new Date();
  const { timeStr, dateStr } = getCurrentIndiaDateTime();

  const isNightSchedule = scheduleTime >= '18:00';
  const isCurrentlyEveningOrNight = timeStr >= '18:00';

  if (isNightSchedule && isCurrentlyEveningOrNight) {
    // Preparing tomorrow morning's newspaper ahead of time
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowDateStr = tomorrow.toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata'
    });
    return { targetDate: tomorrowDateStr, isNextDayNightRun: true };
  }

  return { targetDate: dateStr, isNextDayNightRun: false };
}

/**
 * Rolling Morning Edition Date Calculator:
 * - After today's morning publish time (timeStr > scheduleTime), collects news for TOMORROW'S edition.
 * - Between midnight and morning publish time (timeStr <= scheduleTime), curates & publishes TODAY'S edition.
 */
export function getRollingEditionTargetDate(scheduleTime = '06:00') {
  const { timeStr, dateStr } = getCurrentIndiaDateTime();
  if (timeStr > scheduleTime) {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return getIstDateString(tomorrow);
  }
  return dateStr;
}

function toMinutesOfDay(hhmm = '06:00') {
  const [h, m] = String(hhmm).split(':').map((n) => parseInt(n, 10) || 0);
  return h * 60 + m;
}

/**
 * Check active configurations and trigger generation if scheduled time matches or run was missed.
 * Returns a summary of actions taken for diagnostics / manual tick API.
 */
export async function checkAndTriggerScheduledEpaperJobs() {
  if (isChecking) {
    return { skipped: true, reason: 'Check already in progress' };
  }
  isChecking = true;

  const results = [];

  try {
    const { timeStr } = getCurrentIndiaDateTime();

    // Query all automation configs that are ENABLED
    const activeConfigs = await prisma.epaperAutomationConfig.findMany({
      where: { isEnabled: true },
      include: {
        blueprints: {
          where: { isActive: true }
        }
      }
    });

    if (!activeConfigs || activeConfigs.length === 0) {
      return { skipped: true, reason: 'No active automation configs enabled', checkedAt: timeStr };
    }

    for (const config of activeConfigs) {
      const editionSlug = config.editionSlug || 'patna-main';
      const scheduleTime = config.scheduleTime || '06:00';
      const isRolling = config.rollingCurationEnabled !== false;
      const intervalHours = Math.max(1, Math.min(12, Number(config.curationIntervalHours) || 2));

      const targetDate = isRolling
        ? getRollingEditionTargetDate(scheduleTime)
        : getTargetDateForEdition(scheduleTime).targetDate;

      const activeRun = await prisma.epaperScheduleJobLog.findFirst({
        where: {
          editionSlug,
          targetDate,
          status: { in: ['GENERATING', 'CURATING', 'SAVING'] }
        }
      });

      if (activeRun) {
        results.push({
          editionSlug,
          targetDate,
          status: 'SKIPPED',
          reason: `Job currently active (${activeRun.status})`
        });
        continue;
      }

      const existingIssue = await prisma.paperIssue.findFirst({
        where: {
          edition: { slug: editionSlug },
          publishDate: new Date(`${targetDate}T00:00:00.000Z`),
          deletedAt: null
        },
        include: {
          pages: {
            where: { deletedAt: null },
            include: {
              slots: { where: { deletedAt: null } }
            }
          }
        }
      });

      if (existingIssue && existingIssue.status === 'PUBLISHED') {
        results.push({
          editionSlug,
          targetDate,
          status: 'SKIPPED',
          reason: `PaperIssue is already PUBLISHED for ${targetDate}`
        });
        continue;
      }

      const isExactPublishTime = timeStr === scheduleTime;

      if (isRolling) {
        // 1. Morning Publish Gate at exact configured publish time
        if (isExactPublishTime) {
          console.log(`[EpaperScheduler] Scheduled Publish triggered for "${editionSlug}" (${targetDate}) at ${scheduleTime} IST.`);
          results.push({
            editionSlug,
            targetDate,
            status: 'TRIGGERED_SCHEDULED_PUBLISH',
            reason: `Scheduled Publish Time (${scheduleTime} IST)`
          });
          finalizeMorningEditionPublish({ editionSlug, targetDate }).catch((err) => {
            console.error(`[EpaperScheduler] Scheduled publish error for ${editionSlug}:`, err.message);
          });
          continue;
        }

        // 2. Every-N-Hours News Auto-Update & Smart Upgrade
        const nowMins = toMinutesOfDay(timeStr);
        const pubMins = toMinutesOfDay(scheduleTime);
        const minsBeforePublish = (pubMins - nowMins + 1440) % 1440;
        if (minsBeforePublish > 0 && minsBeforePublish <= 5) {
          results.push({
            editionSlug,
            targetDate,
            status: 'WAITING_FOR_SCHEDULED_PUBLISH',
            reason: `Within 5 minutes of Publish Time (${scheduleTime} IST)`
          });
          continue;
        }

        const intervalMs = intervalHours * 60 * 60 * 1000;
        const lastCuratedMs = config.lastCuratedAt ? new Date(config.lastCuratedAt).getTime() : 0;
        const isIntervalDue = !lastCuratedMs || (Date.now() - lastCuratedMs >= intervalMs);

        if (isIntervalDue) {
          console.log(`[EpaperScheduler] 🔄 Triggering ${intervalHours}h Rolling Curation for "${editionSlug}" -> Draft ${targetDate}`);
          results.push({
            editionSlug,
            targetDate,
            status: 'TRIGGERED_ROLLING_CURATION',
            reason: `Every ${intervalHours}h Trending & Breaking Collection`
          });
          executeRollingCurationCycle({
            editionSlug,
            targetDate,
            manualTrigger: false
          }).catch((err) => {
            console.error(`[EpaperScheduler] Rolling curation error for ${editionSlug}:`, err.message);
          });
        } else {
          const nextInMins = Math.max(1, Math.ceil((intervalMs - (Date.now() - lastCuratedMs)) / 60000));
          results.push({
            editionSlug,
            targetDate,
            status: 'PENDING_NEXT_CURATION',
            reason: `Next ${intervalHours}h trending check in ${nextInMins} min (Publish at ${scheduleTime} IST)`
          });
        }
        continue;
      }

      // Legacy Once-Daily Mode
      const existingCompletedToday = await prisma.epaperScheduleJobLog.findFirst({
        where: {
          editionSlug,
          targetDate,
          status: { in: ['AWAITING_APPROVAL', 'PUBLISHED'] }
        }
      });

      const totalSlotsCount = existingIssue
        ? existingIssue.pages.reduce((acc, p) => acc + (p.slots?.length || 0), 0)
        : 0;
      const blueprintCount = config.blueprints?.length || 8;
      if (existingCompletedToday || (existingIssue && existingIssue.pages.length >= blueprintCount && totalSlotsCount >= blueprintCount * 2)) {
        results.push({
          editionSlug,
          targetDate,
          status: 'SKIPPED',
          reason: `Daily edition already generated for ${targetDate}`
        });
        continue;
      }

      if (isExactPublishTime) {
        const triggerReason = `Exact Time Match (${scheduleTime})`;
        console.log(`[EpaperScheduler] 🚀 Triggering daily generation for "${editionSlug}" on ${targetDate} (${triggerReason}).`);
        results.push({
          editionSlug,
          targetDate,
          status: 'TRIGGERED',
          reason: triggerReason
        });
        executeAutomatedEditionGeneration({
          editionSlug,
          targetDate,
          manualTrigger: false
        }).catch((err) => {
          console.error(`[EpaperScheduler] Failed daily generation for ${editionSlug}:`, err.message);
        });
      } else {
        results.push({
          editionSlug,
          targetDate,
          status: 'PENDING',
          reason: `Waiting for scheduled time ${scheduleTime} (Current: ${timeStr})`
        });
      }
    }

    return {
      success: true,
      checkedAt: timeStr,
      results
    };
  } catch (err) {
    console.warn('[EpaperScheduler] Error during schedule check tick:', err.message);
    return {
      success: false,
      error: err.message
    };
  } finally {
    isChecking = false;
  }
}

/**
 * Start the background scheduler daemon
 */
export async function startEpaperScheduler() {
  if (schedulerInterval) {
    return; // Already started
  }

  console.log('⏰ [EpaperScheduler] Background scheduler initialized. Monitoring Asia/Kolkata daily publication schedules.');

  // On clean server boot, no in-memory generation jobs exist yet; reconcile any orphaned rows from prior crash/restart.
  prisma.epaperScheduleJobLog.updateMany({
    where: {
      status: { in: ['GENERATING', 'CURATING', 'SAVING'] }
    },
    data: {
      status: 'INTERRUPTED',
      completedAt: new Date(),
      errorMessage: 'Server restarted while this run was in progress.'
    }
  }).catch((err) => console.warn('[EpaperScheduler] Boot job cleanup note:', err.message));

  // Initial check 5s after boot (for missed run recovery)
  setTimeout(() => {
    checkAndTriggerScheduledEpaperJobs().catch(() => {});
  }, 5000);

  // Periodic check every 60 seconds (1 minute interval)
  schedulerInterval = setInterval(() => {
    checkAndTriggerScheduledEpaperJobs().catch(() => {});
  }, 60 * 1000);
}

/**
 * Stop the background scheduler
 */
export function stopEpaperScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    console.log('[EpaperScheduler] Scheduler stopped.');
  }
}
