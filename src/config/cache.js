import Redis from 'ioredis';
import { env } from './env.js';

const MAX_MEMORY_ENTRIES = 2000;
const MAX_STALE_ENTRIES = 1000;
const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const L1_HOT_TTL_MS = 5000;
const KEY_PREFIX = 'vartiq:cache:';

// Bounded L1 LRU cache + stale-while-error backup + single-flight stampede lock
const memoryCache = new Map();
const staleFallbackCache = new Map();
const inFlightFetches = new Map();
const localNamespaceVersions = new Map();

let redisClient = null;
let redisReady = false;

function normalizeRedisUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  // Upstash uses TLS on port 6379; automatically upgrade redis:// -> rediss:// if needed
  if (trimmed.includes('.upstash.io') && trimmed.startsWith('redis://')) {
    return trimmed.replace(/^redis:\/\//i, 'rediss://');
  }
  return trimmed;
}

function setMemoryEntry(fullKey, serializedJson, ttlSeconds) {
  if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  const now = Date.now();
  memoryCache.set(fullKey, {
    payload: serializedJson,
    expiresAt: now + ttlSeconds * 1000,
    l1HotUntil: now + Math.min(ttlSeconds * 1000, L1_HOT_TTL_MS)
  });

  if (staleFallbackCache.size >= MAX_STALE_ENTRIES) {
    const oldestStale = staleFallbackCache.keys().next().value;
    if (oldestStale !== undefined) staleFallbackCache.delete(oldestStale);
  }
  staleFallbackCache.set(fullKey, {
    payload: serializedJson,
    savedAt: now
  });
}

function getStaleFallback(fullKey) {
  const entry = staleFallbackCache.get(fullKey);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > STALE_MAX_AGE_MS) {
    staleFallbackCache.delete(fullKey);
    return null;
  }
  return JSON.parse(entry.payload);
}

function getMemoryEntry(fullKey) {
  const entry = memoryCache.get(fullKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(fullKey);
    return null;
  }
  return JSON.parse(entry.payload);
}

/**
 * Initializes optional Redis connection (Upstash TLS or local/VPS Redis).
 * Safe to skip or fail — falls back seamlessly to in-memory cache without crashing the server.
 */
export const connectCache = async () => {
  const url = normalizeRedisUrl(env.REDIS_URL);
  if (!url) {
    console.log('ℹ️  REDIS_URL not set — using built-in in-memory API cache.');
    return;
  }

  try {
    const useTls = url.startsWith('rediss://') || url.includes('.upstash.io');
    redisClient = new Redis(url, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      connectTimeout: 4000,
      lazyConnect: true,
      ...(useTls ? { tls: { rejectUnauthorized: false } } : {}),
      retryStrategy(times) {
        return Math.min(times * 1000, 15000);
      }
    });

    redisClient.on('ready', () => {
      redisReady = true;
      console.log('✅ Redis Cache connected successfully.');
    });

    redisClient.on('close', () => {
      redisReady = false;
    });

    redisClient.on('error', (err) => {
      redisReady = false;
      console.warn('⚠️  Redis Cache warning (using fallback):', err.message);
    });

    await redisClient.connect();
    await redisClient.ping();
    redisReady = true;
  } catch (err) {
    redisReady = false;
    console.warn('⚠️  Redis initial connect skipped (using in-memory fallback):', err.message);
  }
};

async function getNamespaceVersion(namespace) {
  const localVer = localNamespaceVersions.get(namespace) ?? 0;
  if (redisClient && redisReady) {
    try {
      const ver = await redisClient.get(`${KEY_PREFIX}ver:${namespace}`);
      if (ver !== null) {
        const parsed = Number.parseInt(ver, 10);
        const resolved = Number.isNaN(parsed) ? localVer : parsed;
        localNamespaceVersions.set(namespace, resolved);
        return resolved;
      }
      return 0;
    } catch {
      return localVer;
    }
  }
  return localVer;
}

/**
 * Invalidates all cached keys under a namespace (e.g. 'articles', 'videos', 'categories', 'ads')
 * in O(1) using a version bump — avoids slow SCAN/KEYS commands on Upstash.
 */
export async function invalidateCacheNamespace(namespace) {
  const nextLocal = (localNamespaceVersions.get(namespace) ?? 0) + 1;
  localNamespaceVersions.set(namespace, nextLocal);

  // Clear local fallback entries belonging to this namespace
  const prefix = `${KEY_PREFIX}${namespace}:`;
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) memoryCache.delete(key);
  }

  if (redisClient && redisReady) {
    try {
      const newVer = await redisClient.incr(`${KEY_PREFIX}ver:${namespace}`);
      localNamespaceVersions.set(namespace, newVer);
    } catch (err) {
      console.warn(`[Cache] Failed to invalidate Redis namespace "${namespace}":`, err.message);
    }
  }
}

/**
 * Stampede-proof Cache Wrapper:
 * 1) 5s L1 micro-cache absorbs sudden 10,000-user bursts without Redis command spikes
 * 2) Redis shared cache across workers
 * 3) Single-flight Promise lock prevents concurrent duplicate DB queries on cache miss
 * 4) Stale-while-error fallback keeps readers online during brief DB network flickers
 */
export async function cacheWrap(namespace, subKey, ttlSeconds, fetcher, shouldCache = () => true) {
  const version = await getNamespaceVersion(namespace);
  const fullKey = `${KEY_PREFIX}${namespace}:v${version}:${subKey}`;

  // Fast L1 hot check (5s window when Redis is active, full TTL when in-memory fallback)
  try {
    const l1Entry = memoryCache.get(fullKey);
    if (l1Entry) {
      const stillValid = redisClient && redisReady
        ? Date.now() <= l1Entry.l1HotUntil
        : Date.now() <= l1Entry.expiresAt;
      if (stillValid) {
        return JSON.parse(l1Entry.payload);
      }
      if (!(redisClient && redisReady) && Date.now() > l1Entry.expiresAt) {
        memoryCache.delete(fullKey);
      }
    }
  } catch {}

  if (redisClient && redisReady) {
    try {
      const hit = await redisClient.get(fullKey);
      if (hit) {
        setMemoryEntry(fullKey, hit, ttlSeconds);
        return JSON.parse(hit);
      }
    } catch (err) {
      console.warn(`[Cache] Redis GET fallback for ${fullKey}:`, err.message);
    }
  }

  // Coalesce concurrent cache misses onto 1 DB fetch instead of slamming MySQL
  if (inFlightFetches.has(fullKey)) {
    return inFlightFetches.get(fullKey);
  }

  const fetchPromise = (async () => {
    try {
      const freshData = await fetcher();
      if (freshData !== undefined && freshData !== null && shouldCache(freshData)) {
        try {
          const serialized = JSON.stringify(freshData);
          setMemoryEntry(fullKey, serialized, ttlSeconds);
          if (redisClient && redisReady) {
            await redisClient.set(fullKey, serialized, 'EX', ttlSeconds);
          }
        } catch {
          // Non-serializable payload: return without caching
        }
      }
      return freshData;
    } catch (err) {
      const stale = getStaleFallback(fullKey);
      if (stale !== null) {
        console.warn(`[Cache] Serving stale backup for ${fullKey} due to error: ${err.message}`);
        return stale;
      }
      throw err;
    } finally {
      inFlightFetches.delete(fullKey);
    }
  })();

  inFlightFetches.set(fullKey, fetchPromise);
  return fetchPromise;
}

export function getCacheStats() {
  return {
    provider: redisClient && redisReady ? 'redis' : 'memory',
    redisConnected: Boolean(redisClient && redisReady),
    memoryEntries: memoryCache.size
  };
}
