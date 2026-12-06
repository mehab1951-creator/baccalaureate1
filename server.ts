import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { settings } from './config/settings.ts';
import { getDb } from './server/db.ts';
import adminRoutes from './server/routes/admin.ts';
import authRoutes from './server/routes/auth.ts';
import configRoutes from './server/routes/config.ts';
import requestRoutes from './server/routes/requests.ts';

async function startServer(): Promise<void> {
  // Initialize SQLite database & seed env Admin if configured
  getDb();

  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // API routes
  app.use('/api/auth', authRoutes);
  app.use('/api/config', configRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/admin', adminRoutes);

  // Centralized error handling for API routes & Multer uploads
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({
          error: 'حجم ملف إثبات الدفع يتجاوز الحد الأقصى المسموح به (10 ميجابايت).',
        });
        return;
      }
      res.status(400).json({ error: 'حدث خطأ أثناء رفع ملف إثبات الدفع.' });
      return;
    }

    if (err instanceof Error) {
      res.status(400).json({ error: err.message });
      return;
    }

    res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(settings.PORT, '0.0.0.0', () => {
    console.log(
      `[${settings.PLATFORM_NAME}] Server running on http://0.0.0.0:${settings.PORT}`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
