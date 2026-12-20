import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { publicRouter } from './routes/public.ts';
import { authRouter } from './routes/auth.ts';
import { portalRouter } from './routes/portal.ts';
import { skuAiRouter } from './routes/skuAi.ts';
import {
  assertValidSupabaseSecretKey,
  getSupabaseConfig,
  getSupabaseKeyRoleHint,
  getSupabaseProjectRef,
} from './supabase.ts';
import { getStore } from './store/index.ts';
import { HttpError } from './media.ts';

export function createApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '6mb' }));

  // Security headers suitable for preview iframe & standalone production
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    try {
      const store = getStore();
      const cfg = getSupabaseConfig();
      if (store.mode === 'supabase') {
        assertValidSupabaseSecretKey(cfg);
      }
      res.json({
        ok: true,
        mode: store.mode,
        projectRef: store.mode === 'supabase' ? getSupabaseProjectRef(cfg.url) : null,
        secretKeyRole: store.mode === 'supabase' ? getSupabaseKeyRoleHint(cfg.secretKey) : null,
        publishableKeyRole: store.mode === 'supabase' ? getSupabaseKeyRoleHint(cfg.publishableKey) : null,
      });
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.status).json({ ok: false, error: err.message });
        return;
      }
      res.status(500).json({ ok: false, error: 'Health check failed.' });
    }
  });

  // Local fallback upload route when running without Supabase Storage
  if (!getSupabaseConfig().isConfigured) {
    const publicUploadsDir = path.resolve(process.cwd(), 'data', 'uploads', 'public');
    app.get('/uploads/:filename', (req, res) => {
      const filename = req.params.filename;
      if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename)) {
        res.status(400).send('Invalid filename');
        return;
      }
      const resolved = path.resolve(publicUploadsDir, filename);
      if (!resolved.startsWith(publicUploadsDir + path.sep) || !fs.existsSync(resolved)) {
        res.status(404).send('Not found');
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.sendFile(resolved);
    });
  }

  app.get('/sitemap.xml', (req, res) => {
    const rawHost = String(req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').replace(/[^a-zA-Z0-9.:-]/g, '');
    const protoHeader = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const proto = protoHeader === 'http' ? 'http' : 'https';
    const baseUrl = `${proto}://${rawHost || 'localhost:3000'}`;
    const pages = ['/', '/about', '/academics', '/gallery', '/news', '/contact'];
    const urls = pages
      .map(
        (route, idx) =>
          `  <url>\n    <loc>${baseUrl}${route}</loc>\n    <changefreq>${route === '/news' ? 'weekly' : 'monthly'}</changefreq>\n    <priority>${idx === 0 ? '1.0' : '0.8'}</priority>\n  </url>`
      )
      .join('\n');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  });

  app.use('/api/public', publicRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/portal', portalRouter);
  app.use('/api/sku-ai', skuAiRouter);

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request payload.' });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Unhandled express error:', err);
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  return app;
}
