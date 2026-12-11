/**
 * Redis + BullMQ Background Queue Manager
 * Drives persistent, crash-safe news aggregation, draft synthesis, and scheduled publishing.
 * Degrades cleanly to in-process execution if REDIS_URL is unavailable.
 */

import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { env } from '../../config/env.js';

const QUEUE_NAME = 'vartiq-news-aggregation';

let connection = null;
let newsQueue = null;
let newsWorker = null;
let queueStatus = {
  mode: 'IN_PROCESS_FALLBACK',
  redisConnected: false,
  lastError: null
};

function normalizeRedisUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('.upstash.io') && trimmed.startsWith('redis://')) {
    return trimmed.replace(/^redis:\/\//i, 'rediss://');
  }
  return trimmed;
}

function buildBullRedisConnection() {
  const url = normalizeRedisUrl(env.REDIS_URL);
  if (!url) return null;

  const useTls = url.startsWith('rediss://') || url.includes('.upstash.io');
  return new Redis(url, {
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: false,
    connectTimeout: 5000,
    ...(useTls ? { tls: { rejectUnauthorized: false } } : {}),
    retryStrategy(times) {
      return Math.min(times * 1500, 20000);
    }
  });
}

async function processJobDispatch(name, data = {}) {
  const aggregator = await import('./newsAggregator.service.js');

  if (name === 'FETCH_ALL_SOURCES') {
    return aggregator.runNewsAggregationCycle(data);
  }
  if (name === 'VERIFY_AND_PREPARE_ARTICLE') {
    return aggregator.synthesizeArticleDraftFromCluster(data.clusterId, data.options || {});
  }
  if (name === 'PUBLISH_SCHEDULED_ARTICLES') {
    return aggregator.publishDueScheduledArticles();
  }
  return { skipped: true, reason: `Unknown job name: ${name}` };
}

/**
 * Initialize BullMQ Queue, Worker, and recurring repeatable jobs on boot
 */
export async function startNewsQueueSystem() {
  if (newsWorker) return queueStatus;

  const conn = buildBullRedisConnection();
  if (!conn) {
    console.log('ℹ️  [NewsQueue] REDIS_URL not set — using built-in timer/in-process aggregation fallback.');
    startInProcessFallbackTimers();
    return queueStatus;
  }

  try {
    await conn.ping();
    connection = conn;

    newsQueue = new Queue(QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 50,
        removeOnFail: 30
      }
    });

    newsWorker = new Worker(
      QUEUE_NAME,
      async (job) => processJobDispatch(job.name, job.data || {}),
      {
        connection: buildBullRedisConnection(),
        concurrency: 2
      }
    );

    newsWorker.on('failed', (job, err) => {
      console.warn(`[NewsQueue] Job ${job?.name} failed:`, err.message);
    });

    // Register recurring jobs cleanly via BullMQ v6 JobScheduler API
    if (typeof newsQueue.upsertJobScheduler === 'function') {
      await newsQueue.upsertJobScheduler(
        'recurring-fetch-sources-15m',
        { every: 15 * 60 * 1000 },
        {
          name: 'FETCH_ALL_SOURCES',
          data: { trigger: 'SCHEDULED_15M', maxAutoDrafts: 4 }
        }
      );

      await newsQueue.upsertJobScheduler(
        'recurring-publish-scheduled-1m',
        { every: 60 * 1000 },
        {
          name: 'PUBLISH_SCHEDULED_ARTICLES',
          data: {}
        }
      );
    } else {
      startInProcessFallbackTimers();
    }

    queueStatus = {
      mode: 'BULLMQ_REDIS',
      redisConnected: true,
      lastError: null
    };
    console.log('✅ [NewsQueue] Redis + BullMQ persistent aggregation worker started.');
    return queueStatus;
  } catch (err) {
    queueStatus = {
      mode: 'IN_PROCESS_FALLBACK',
      redisConnected: false,
      lastError: err.message
    };
    console.warn('⚠️  [NewsQueue] BullMQ Redis init failed (using safe fallback):', err.message);
    try {
      conn.disconnect();
    } catch {}
    startInProcessFallbackTimers();
    return queueStatus;
  }
}

let fallbackStarted = false;
function startInProcessFallbackTimers() {
  if (fallbackStarted) return;
  fallbackStarted = true;

  setInterval(() => {
    processJobDispatch('PUBLISH_SCHEDULED_ARTICLES', {}).catch(() => {});
  }, 60 * 1000);

  setInterval(() => {
    processJobDispatch('FETCH_ALL_SOURCES', { trigger: 'FALLBACK_15M' }).catch(() => {});
  }, 15 * 60 * 1000);
}

/**
 * Enqueue a job cleanly into BullMQ, or execute directly if running in fallback mode
 */
export async function enqueueNewsJob(name, data = {}) {
  if (newsQueue && queueStatus.redisConnected) {
    const job = await newsQueue.add(name, data, {
      jobId: data.dedupJobId || undefined
    });
    return {
      queued: true,
      mode: 'BULLMQ_REDIS',
      jobId: job.id
    };
  }

  const result = await processJobDispatch(name, data);
  return {
    queued: false,
    mode: 'IN_PROCESS_FALLBACK',
    result
  };
}

/**
 * Report live queue & Redis status to Admin Dashboard
 */
export async function getNewsQueueStats() {
  if (!newsQueue || !queueStatus.redisConnected) {
    return {
      ...queueStatus,
      counts: { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 }
    };
  }

  try {
    const counts = await newsQueue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
    return {
      ...queueStatus,
      counts
    };
  } catch (err) {
    return {
      ...queueStatus,
      lastError: err.message,
      counts: { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 }
    };
  }
}
