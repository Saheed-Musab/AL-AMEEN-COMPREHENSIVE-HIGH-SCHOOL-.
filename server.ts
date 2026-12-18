import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createApp } from './server/app.ts';
import { initDatabase } from './server/db.ts';
import { getSupabaseConfig, isProductionEnvironment } from './server/supabase.ts';

if (!isProductionEnvironment() || !getSupabaseConfig().isConfigured) {
  initDatabase();
}

const app = createApp();
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { maxAge: '7d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const mode = getSupabaseConfig().isConfigured ? 'Supabase PostgreSQL' : 'Local SQLite fallback';
    console.log(`Al-Ameen Comprehensive High School server running on port ${PORT} (${mode})`);
  });
}

startServer();
