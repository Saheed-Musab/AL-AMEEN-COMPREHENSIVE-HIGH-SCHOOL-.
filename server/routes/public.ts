import { Router } from 'express';
import { createDistributedRateLimit } from '../rateLimit.ts';
import { getStore, handleRouteError } from '../store/index.ts';

export const publicRouter = Router();

const enquiryRateLimit = createDistributedRateLimit({
  scope: 'public_enquiry',
  limit: 8,
  windowSeconds: 60,
  message: 'Too many enquiry submissions. Please wait a minute before trying again.',
});

publicRouter.get('/stream', (_req, res) => {
  res.status(410).json({
    error: 'Server-Sent Events have been replaced by lightweight polling on /api/public/version.',
  });
});

publicRouter.get('/version', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const version = await getStore().getPublicVersion();
    res.json(version);
  } catch (err) {
    handleRouteError(res, err);
  }
});

publicRouter.get('/bootstrap', async (_req, res) => {
  try {
    const data = await getStore().getPublicBootstrap();
    res.json(data);
  } catch (err) {
    handleRouteError(res, err);
  }
});

publicRouter.post('/enquiries', enquiryRateLimit, async (req, res) => {
  try {
    const result = await getStore().createPublicEnquiry(req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});
