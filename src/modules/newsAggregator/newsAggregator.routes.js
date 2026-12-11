import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware.js';
import * as controller from './newsAggregator.controller.js';

const router = Router();
const adminOnly = authMiddleware(['ADMIN', 'SUPER_ADMIN']);

router.get('/stats', adminOnly, controller.getAggregationStats);
router.get('/sources', adminOnly, controller.getNewsSources);
router.patch('/sources/:slug', adminOnly, controller.toggleNewsSource);
router.post('/sync', adminOnly, controller.triggerAggregationSync);
router.get('/clusters', adminOnly, controller.getVerifiedClusters);
router.post('/clusters/:id/draft', adminOnly, controller.draftClusterToReviewQueue);

export default router;
