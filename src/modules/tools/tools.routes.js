import { Router } from 'express';
import { sendSuccess } from '../../utils/response.js';

const router = Router();

// Lightweight in-memory LRU-style cache so common Hindi words respond instantly (<1ms)
const MAX_CACHE_ENTRIES = 2500;
const translitCache = new Map();

function setCache(key, value) {
  if (translitCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = translitCache.keys().next().value;
    if (oldestKey !== undefined) {
      translitCache.delete(oldestKey);
    }
  }
  translitCache.set(key, value);
}

/**
 * GET /api/v1/tools/transliterate?q=dhiraj&num=5
 * Proxies Google Input Tools Hindi phonetic transliteration server-side (CORS-free).
 */
router.get('/transliterate', async (req, res) => {
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const num = Math.min(8, Math.max(1, parseInt(req.query.num, 10) || 5));

  if (!rawQuery || rawQuery.length > 60 || !/[a-zA-Z]/.test(rawQuery)) {
    return sendSuccess(res, 'No transliteration needed', {
      query: rawQuery,
      suggestions: rawQuery ? [rawQuery] : []
    });
  }

  const cacheKey = `${rawQuery.toLowerCase()}::${num}`;
  if (translitCache.has(cacheKey)) {
    return sendSuccess(res, 'Transliteration suggestions retrieved (cached)', {
      query: rawQuery,
      suggestions: translitCache.get(cacheKey),
      cached: true
    });
  }

  try {
    const url =
      `https://inputtools.google.com/request?text=${encodeURIComponent(rawQuery)}` +
      `&itc=hi-t-i0-und&num=${num}&cp=0&cs=1&ie=utf-8&oe=utf-8`;

    const response = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(2500),
      headers: { Accept: 'application/json' }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = await response.json();
    // Format: ["SUCCESS", [["dhiraj", ["धीरज", "धीरझ", ...], ...]]]
    const rawCandidates =
      Array.isArray(payload) &&
      payload[0] === 'SUCCESS' &&
      Array.isArray(payload[1]?.[0]?.[1])
        ? payload[1][0][1]
        : [];

    const suggestions = Array.from(
      new Set([...rawCandidates.filter(Boolean), rawQuery])
    ).slice(0, num + 1);

    if (rawCandidates.length > 0) {
      setCache(cacheKey, suggestions);
    }

    return sendSuccess(res, 'Transliteration suggestions retrieved', {
      query: rawQuery,
      suggestions
    });
  } catch (err) {
    console.warn('[Transliterate Proxy Fallback]:', err.message);
    return sendSuccess(res, 'Transliteration fallback', {
      query: rawQuery,
      suggestions: [rawQuery],
      fallback: true
    });
  }
});

export default router;
