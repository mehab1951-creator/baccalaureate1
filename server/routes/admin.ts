import express from 'express';
import { getDb, type DbResearchPackage, type DbResearchRequest } from '../db.ts';
import { requireAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import { serializePackageRow, serializeRequestRow } from './requests.ts';
import {
  isPackageGenerating,
  isResearchGenerating,
  runPackageGenerationJob,
  runResearchGenerationJob,
  syncParentPackageStatus,
} from '../services/researchPipeline.ts';

const router = express.Router();

router.use(requireAdmin);

const VALID_STATUSES = [
  'PENDING_PAYMENT_REVIEW',
  'GENERATING',
  'COMPLETED',
  'REJECTED',
  'FAILED',
];

router.get('/requests', (req, res) => {
  const db = getDb();
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const hasFilter = VALID_STATUSES.includes(statusFilter);

  const singleRows = (
    hasFilter
      ? db
          .prepare(
            `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_requests r
             JOIN users u ON u.id = r.user_id
             WHERE r.package_id IS NULL AND r.status = ?
             ORDER BY r.created_at DESC, r.id DESC`
          )
          .all(statusFilter)
      : db
          .prepare(
            `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_requests r
             JOIN users u ON u.id = r.user_id
             WHERE r.package_id IS NULL
             ORDER BY r.created_at DESC, r.id DESC`
          )
          .all()
  ) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  const packageRows = (
    hasFilter
      ? db
          .prepare(
            `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_packages p
             JOIN users u ON u.id = p.user_id
             WHERE p.status = ?
             ORDER BY p.created_at DESC, p.id DESC`
          )
          .all(statusFilter)
      : db
          .prepare(
            `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_packages p
             JOIN users u ON u.id = p.user_id
             ORDER BY p.created_at DESC, p.id DESC`
          )
          .all()
  ) as (DbResearchPackage & { owner_phone: string; owner_name: string })[];

  const childRows = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.package_id IS NOT NULL
       ORDER BY r.id ASC`
    )
    .all() as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  const childrenByPackage = new Map<
    number,
    (DbResearchRequest & { owner_phone: string; owner_name: string })[]
  >();
  for (const child of childRows) {
    if (!child.package_id) continue;
    const list = childrenByPackage.get(child.package_id) || [];
    list.push(child);
    childrenByPackage.set(child.package_id, list);
  }

  const singleStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_requests
       WHERE package_id IS NULL`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  const pkgStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_packages`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  res.json({
    requests: singleRows.map(serializeRequestRow),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [])
    ),
    stats: {
      total: (singleStats.total || 0) + (pkgStats.total || 0),
      pending: (singleStats.pending || 0) + (pkgStats.pending || 0),
      generating: (singleStats.generating || 0) + (pkgStats.generating || 0),
      completed: (singleStats.completed || 0) + (pkgStats.completed || 0),
      rejected: (singleStats.rejected || 0) + (pkgStats.rejected || 0),
      failed: (singleStats.failed || 0) + (pkgStats.failed || 0),
      singleTotal: singleStats.total || 0,
      packagesTotal: pkgStats.total || 0,
    },
  });
});

router.post(
  '/packages/:id/approve-and-generate',
  (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الباكدج غير صالح.' });
      return;
    }

    const db = getDb();
    const pkg = db
      .prepare('SELECT * FROM research_packages WHERE id = ?')
      .get(id) as DbResearchPackage | undefined;

    if (!pkg) {
      res.status(404).json({ error: 'طلب الباكدج غير موجود.' });
      return;
    }

    if (pkg.status === 'GENERATING' || isPackageGenerating(id)) {
      res.status(409).json({
        error: 'جاري إعداد وتوليد أبحاث هذا الباكدج حالياً بالفعل.',
      });
      return;
    }

    if (pkg.status === 'COMPLETED') {
      res.status(400).json({
        error: 'تم إعداد واكتمال جميع أبحاث هذا الباكدج مسبقاً.',
      });
      return;
    }

    const approveTx = db.transaction(() => {
      db.prepare(
        `UPDATE research_packages
         SET status = 'GENERATING',
             rejection_reason = NULL,
             approved_by_user_id = ?,
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, id);

      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             rejection_reason = NULL,
             generation_error = NULL,
             approved_by_user_id = ?,
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE package_id = ? AND status != 'COMPLETED'`
      ).run(req.user!.id, id);
    });
    approveTx();

    void runPackageGenerationJob(id);

    const updatedPkg = db
      .prepare(
        `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_packages p
         JOIN users u ON u.id = p.user_id
         WHERE p.id = ?`
      )
      .get(id) as DbResearchPackage & { owner_phone: string; owner_name: string };

    const updatedChildren = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         JOIN users u ON u.id = r.user_id
         WHERE r.package_id = ?
         ORDER BY r.id ASC`
      )
      .all(id) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

    res.json({
      message: 'تم اعتماد الدفع وبدء توليد أبحاث الباكدج الأربعة بالتسلسل.',
      package: serializePackageRow(updatedPkg, updatedChildren),
    });
  }
);

router.post('/packages/:id/reject', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الباكدج غير صالح.' });
    return;
  }

  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
      ? req.body.reason.trim().slice(0, 400)
      : 'تعذر التحقق من إثبات الدفع المرفق للباكدج. يرجى مراجعة الإدارة أو إعادة الرفع.';

  const db = getDb();
  const pkg = db
    .prepare('SELECT * FROM research_packages WHERE id = ?')
    .get(id) as DbResearchPackage | undefined;

  if (!pkg) {
    res.status(404).json({ error: 'طلب الباكدج غير موجود.' });
    return;
  }

  if (pkg.status === 'GENERATING' || isPackageGenerating(id)) {
    res.status(409).json({ error: 'لا يمكن رفض الباكدج أثناء جريان التوليد.' });
    return;
  }

  const rejectTx = db.transaction(() => {
    db.prepare(
      `UPDATE research_packages
       SET status = 'REJECTED',
           rejection_reason = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(reason, id);

    db.prepare(
      `UPDATE research_requests
       SET status = 'REJECTED',
           rejection_reason = ?,
           updated_at = datetime('now')
       WHERE package_id = ? AND status != 'COMPLETED'`
    ).run(reason, id);
  });
  rejectTx();

  const updatedPkg = db
    .prepare(
      `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_packages p
       JOIN users u ON u.id = p.user_id
       WHERE p.id = ?`
    )
    .get(id) as DbResearchPackage & { owner_phone: string; owner_name: string };

  const updatedChildren = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.package_id = ?
       ORDER BY r.id ASC`
    )
    .all(id) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  res.json({
    message: 'تم رفض الباكدج وتحديث الحالة بنجاح.',
    package: serializePackageRow(updatedPkg, updatedChildren),
  });
});

router.post(
  '/requests/:id/approve-and-generate',
  (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الطلب غير صالح.' });
      return;
    }

    const db = getDb();
    const row = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(id) as DbResearchRequest | undefined;

    if (!row) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }

    if (row.status === 'GENERATING' || isResearchGenerating(id)) {
      res.status(409).json({ error: 'جاري إعداد وتوليد هذا البحث حالياً بالفعل.' });
      return;
    }

    if (row.status === 'COMPLETED') {
      res.status(400).json({ error: 'تم إعداد هذا البحث واكتماله مسبقاً.' });
      return;
    }

    db.prepare(
      `UPDATE research_requests
       SET status = 'GENERATING',
           rejection_reason = NULL,
           generation_error = NULL,
           approved_by_user_id = ?,
           approved_at = COALESCE(approved_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, id);

    if (row.package_id) {
      syncParentPackageStatus(row.package_id);
    }

    // Trigger asynchronous multi-section AI generation + PDF creation
    void runResearchGenerationJob(id);

    const updated = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         JOIN users u ON u.id = r.user_id
         WHERE r.id = ?`
      )
      .get(id) as DbResearchRequest & {
      owner_phone: string;
      owner_name: string;
    };

    res.json({
      message: 'تم اعتماد الدفع وبدء توليد البحث وتجهيز ملف PDF.',
      request: serializeRequestRow(updated),
    });
  }
);

router.post('/requests/:id/reject', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
      ? req.body.reason.trim().slice(0, 400)
      : 'تعذر التحقق من إثبات الدفع المرفق. يرجى مراجعة الإدارة أو إعادة الرفع.';

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (row.status === 'GENERATING' || isResearchGenerating(id)) {
    res.status(409).json({ error: 'لا يمكن رفض الطلب أثناء جريان التوليد.' });
    return;
  }

  db.prepare(
    `UPDATE research_requests
     SET status = 'REJECTED',
         rejection_reason = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, id);

  if (row.package_id) {
    syncParentPackageStatus(row.package_id);
  }

  const updated = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.id = ?`
    )
    .get(id) as DbResearchRequest & {
    owner_phone: string;
    owner_name: string;
  };

  res.json({
    message: 'تم رفض الطلب وتحديث الحالة بنجاح.',
    request: serializeRequestRow(updated),
  });
});

export default router;
