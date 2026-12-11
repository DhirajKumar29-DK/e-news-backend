import { Router } from 'express';
import { getCacheStats } from '../config/cache.js';
import authRoutes from '../modules/auth/auth.routes.js';
import reporterRoutes from '../modules/reporter/reporter.routes.js';
import editionRoutes from '../modules/edition/edition.routes.js';
import epaperRoutes from '../modules/epaper/epaper.routes.js';
import articleRoutes from '../modules/article/article.routes.js';
import videoRoutes from '../modules/video/video.routes.js';
import horoscopeRoutes from '../modules/horoscope/horoscope.routes.js';
import weatherRoutes from '../modules/weather/weather.routes.js';
import categoryRoutes from '../modules/category/category.routes.js';
import cricketRoutes from '../modules/cricket/cricket.routes.js';
import adRoutes from '../modules/ad/ad.routes.js';
import aiSettingsRoutes from '../modules/aiSettings/aiSettings.routes.js';
import pushRoutes from '../modules/push/push.routes.js';
import toolsRoutes from '../modules/tools/tools.routes.js';
import newsAggregatorRoutes from '../modules/newsAggregator/newsAggregator.routes.js';

const router = Router();

// Base Health Check
router.get('/health', (req, res) => {
  res.json({
    status: 'online',
    message: 'Backend server is running cleanly.',
    cache: getCacheStats()
  });
});

// Module Routes Mount Points
router.use('/auth', authRoutes);
router.use('/reporters', reporterRoutes);
router.use('/editions', editionRoutes);
router.use('/epaper', epaperRoutes);
router.use('/articles', articleRoutes);
router.use('/videos', videoRoutes);
router.use('/horoscope', horoscopeRoutes);
router.use('/weather', weatherRoutes);
router.use('/categories', categoryRoutes);
router.use('/cricket', cricketRoutes);
router.use('/ads', adRoutes);
router.use('/ai-settings', aiSettingsRoutes);
router.use('/push', pushRoutes);
router.use('/tools', toolsRoutes);
router.use('/news-aggregator', newsAggregatorRoutes);

export default router;
