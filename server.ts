import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { settings } from './config/settings.ts';
import { getDb } from './server/db.ts';
import adminRoutes from './server/routes/admin.ts';
import authRoutes from './server/routes/auth.ts';
import configRoutes from './server/routes/config.ts';
import requestRoutes from './server/routes/requests.ts';
import { invalidateLegacyBrandedPdfs } from './server/services/researchPipeline.ts';

async function startServer(): Promise<void> {
  // Initialize SQLite database & seed env Admin if configured
  getDb();

  const app = express();
  app.set('trust proxy', 1);

  app.use('/api/admin/cloud-restore', express.json({ limit: '100mb' }));
  app.use('/api/admin/backup/import-batch', express.json({ limit: '25mb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // API routes
  app.use('/api/auth', authRoutes);
  app.use('/api/config', configRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'خدمة الـ API المطلوبة غير موجودة.' });
  });

  // Centralized error handling for API routes & Multer uploads
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }

    console.error('[API Error]', req.method, req.originalUrl, err);

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({
          error: req.path.includes('/backup')
            ? 'حجم ملف النسخة الاحتياطية يتجاوز الحد الأقصى المسموح به.'
            : 'حجم ملف إثبات الدفع يتجاوز الحد الأقصى المسموح به (10 ميجابايت).',
        });
        return;
      }
      res.status(400).json({ error: `حدث خطأ أثناء رفع الملف (${err.code}).` });
      return;
    }

    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: 'صيغة بيانات JSON المرسلة غير صالحة.' });
      return;
    }

    if (err instanceof Error) {
      const httpErr = err as Error & { status?: unknown; statusCode?: unknown };
      const explicitStatus =
        typeof httpErr.status === 'number'
          ? httpErr.status
          : typeof httpErr.statusCode === 'number'
            ? httpErr.statusCode
            : 500;
      const safeStatus = explicitStatus >= 400 && explicitStatus <= 599 ? explicitStatus : 500;
      res.status(safeStatus).json({ error: err.message || 'حدث خطأ داخلي في الخادم.' });
      return;
    }

    res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed) {
          next();
          return;
        }
        const safeCode = transformed.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled */'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(safeCode);
      } catch (err) {
        next(err);
      }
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
    setTimeout(() => {
      try {
        invalidateLegacyBrandedPdfs();
      } catch (err) {
        console.error('[Pipeline] Legacy PDF invalidation failed:', err);
      }
    }, 1500);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
