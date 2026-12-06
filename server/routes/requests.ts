import express from 'express';
import fs from 'node:fs';
import { settings } from '../../config/settings.ts';
import {
  generatePackageCode,
  generateReferenceCode,
  getDb,
  normalizePhone,
  type DbResearchPackage,
  type DbResearchRequest,
  type ParticipantRecord,
} from '../db.ts';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  proofUpload,
  resolveSafePdfPath,
  resolveSafeProofPath,
  saveValidatedProofFile,
} from '../middleware/upload.ts';
import {
  suggestFiveQuestions,
  suggestPackageTopicsAndQuestions,
} from '../services/aiResearch.ts';

const router = express.Router();

export function serializeRequestRow(
  row: DbResearchRequest & { owner_phone?: string; owner_name?: string }
) {
  let participants: ParticipantRecord[] = [];
  let questions: string[] = [];
  try {
    participants = JSON.parse(row.participants_json) as ParticipantRecord[];
  } catch {
    participants = [];
  }
  try {
    questions = JSON.parse(row.questions_json) as string[];
  } catch {
    questions = [];
  }

  return {
    id: row.id,
    referenceCode: row.reference_code,
    userId: row.user_id,
    packageId: row.package_id ?? null,
    trackLabel: row.track_label ?? null,
    ownerPhone: row.owner_phone || undefined,
    ownerName: row.owner_name || undefined,
    studentName: row.student_name,
    schoolName: row.school_name,
    educationalAdmin: row.educational_admin,
    subject: row.subject,
    researchTitle: row.research_title,
    participationMode: row.participation_mode,
    participants,
    questions,
    paymentMethod: row.payment_method,
    paymentAmountEgp: row.payment_amount_egp,
    proofOriginalName: row.proof_original_name,
    proofMimeType: row.proof_mime_type,
    status: row.status,
    rejectionReason: row.rejection_reason,
    generationError: row.generation_error,
    wordCount: row.word_count,
    pageCount: row.page_count,
    approvedAt: row.approved_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializePackageRow(
  pkg: DbResearchPackage & { owner_phone?: string; owner_name?: string },
  children: (DbResearchRequest & { owner_phone?: string; owner_name?: string })[]
) {
  let participants: ParticipantRecord[] = [];
  try {
    participants = JSON.parse(pkg.participants_json) as ParticipantRecord[];
  } catch {
    participants = [];
  }

  return {
    id: pkg.id,
    packageCode: pkg.package_code,
    userId: pkg.user_id,
    ownerPhone: pkg.owner_phone || undefined,
    ownerName: pkg.owner_name || undefined,
    studentName: pkg.student_name,
    schoolName: pkg.school_name,
    educationalAdmin: pkg.educational_admin,
    trackId: pkg.track_id,
    trackLabel: pkg.track_label,
    fourthSubject: pkg.fourth_subject,
    participationMode: pkg.participation_mode,
    participants,
    paymentMethod: pkg.payment_method,
    paymentAmountEgp: pkg.payment_amount_egp,
    proofOriginalName: pkg.proof_original_name,
    proofMimeType: pkg.proof_mime_type,
    status: pkg.status,
    rejectionReason: pkg.rejection_reason,
    approvedAt: pkg.approved_at,
    completedAt: pkg.completed_at,
    createdAt: pkg.created_at,
    updatedAt: pkg.updated_at,
    researches: children.map(serializeRequestRow),
  };
}

function validateAndSanitizeParticipants(
  participationMode: string,
  rawParticipants: unknown
): { participants?: ParticipantRecord[]; error?: string } {
  if (participationMode !== 'INDIVIDUAL' && participationMode !== 'GROUP') {
    return { error: 'يرجى اختيار نظام المشاركة (فردي أو جماعي).' };
  }

  if (!Array.isArray(rawParticipants)) {
    return { error: 'بيانات الطلاب المشاركين غير صالحة.' };
  }

  const sanitizedParticipants: ParticipantRecord[] = rawParticipants.map(
    (item, idx) => {
      const obj = (typeof item === 'object' && item !== null ? item : {}) as Record<
        string,
        unknown
      >;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      const phone =
        typeof obj.phone === 'string' ? normalizePhone(obj.phone) : '';
      const role = typeof obj.role === 'string' ? obj.role.trim() : '';
      const qNums = Array.isArray(obj.questionNumbers)
        ? Array.from(
            new Set(
              obj.questionNumbers
                .map((n) => Number(n))
                .filter(
                  (n) =>
                    Number.isInteger(n) &&
                    n >= 1 &&
                    n <= settings.QUESTIONS_COUNT
                )
            )
          ).sort((a, b) => a - b)
        : [];

      return {
        index: idx + 1,
        name,
        phone,
        role,
        questionNumbers: qNums,
      };
    }
  );

  if (participationMode === 'INDIVIDUAL') {
    if (
      sanitizedParticipants.length !== 1 ||
      sanitizedParticipants[0].name.length < 3
    ) {
      return {
        error: 'في البحث الفردي يجب إدخال اسم الطالب المشارك كاملاً.',
      };
    }
    sanitizedParticipants[0].questionNumbers = [1, 2, 3, 4, 5];
    sanitizedParticipants[0].role =
      sanitizedParticipants[0].role || 'الباحث الرئيسي (جميع الأسئلة)';
    return { participants: sanitizedParticipants };
  }

  if (
    sanitizedParticipants.length < 2 ||
    sanitizedParticipants.length > settings.MAX_GROUP_STUDENTS
  ) {
    return {
      error: `في البحث الجماعي يجب أن يكون عدد الطلاب من 2 إلى ${settings.MAX_GROUP_STUDENTS} طلاب.`,
    };
  }
  if (sanitizedParticipants.some((p) => p.name.length < 3)) {
    return {
      error: 'يرجى كتابة الاسم الكامل لكل طالب في المجموعة.',
    };
  }

  const covered = new Set<number>();
  for (const p of sanitizedParticipants) {
    if (p.questionNumbers.length === 0) {
      return {
        error: `يرجى تحديد السؤال المخصص للطالب (${p.name}).`,
      };
    }
    for (const qn of p.questionNumbers) {
      covered.add(qn);
    }
  }

  for (let qn = 1; qn <= settings.QUESTIONS_COUNT; qn += 1) {
    if (!covered.has(qn)) {
      return {
        error: `يجب إسناد السؤال رقم ${qn} إلى أحد طلاب المجموعة.`,
      };
    }
  }

  return { participants: sanitizedParticipants };
}

router.post(
  '/suggest-questions',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const subject =
      typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    const researchTitle =
      typeof req.body?.researchTitle === 'string'
        ? req.body.researchTitle.trim()
        : '';

    if (subject.length < 2 || researchTitle.length < 5) {
      res.status(400).json({
        error: 'يرجى إدخال اسم المادة وعنوان البحث أولاً لاقتراح الأسئلة الخمسة.',
      });
      return;
    }

    try {
      const questions = await suggestFiveQuestions(subject, researchTitle);
      res.json({ questions });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر اقتراح الأسئلة عبر الذكاء الاصطناعي.';
      res.status(502).json({ error: message });
    }
  }
);

router.post(
  '/suggest-package',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const trackId =
      typeof req.body?.trackId === 'string' ? req.body.trackId.trim() : '';
    const fourthSubject =
      typeof req.body?.fourthSubject === 'string'
        ? req.body.fourthSubject.trim()
        : '';

    const track = settings.BACCALAUREATE_TRACKS.find((t) => t.id === trackId);
    if (!track || !track.fourthSubjectOptions.includes(fourthSubject)) {
      res.status(400).json({
        error: 'يرجى اختيار المسار الدراسي والمادة الرابعة المتاحة له أولاً.',
      });
      return;
    }

    try {
      const items = await suggestPackageTopicsAndQuestions(
        track.label,
        fourthSubject
      );
      res.json({ items });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر اقتراح عناوين وأسئلة الباكدج عبر الذكاء الاصطناعي.';
      res.status(502).json({ error: message });
    }
  }
);

router.post(
  '/package',
  requireAuth,
  proofUpload.single('proof'),
  (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    if (!req.file) {
      res.status(400).json({
        error: `يجب إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${settings.PACKAGE_PRICE_EGP} جنيه مصري قبل إرسال طلب الباكدج.`,
      });
      return;
    }

    const studentName =
      typeof req.body?.studentName === 'string' ? req.body.studentName.trim() : '';
    const schoolName =
      typeof req.body?.schoolName === 'string' ? req.body.schoolName.trim() : '';
    const educationalAdmin =
      typeof req.body?.educationalAdmin === 'string'
        ? req.body.educationalAdmin.trim()
        : '';
    const trackId =
      typeof req.body?.trackId === 'string' ? req.body.trackId.trim() : '';
    const fourthSubject =
      typeof req.body?.fourthSubject === 'string'
        ? req.body.fourthSubject.trim()
        : '';
    const participationMode = String(req.body?.participationMode || '');
    const paymentMethod = req.body?.paymentMethod;

    if (
      studentName.length < 3 ||
      schoolName.length < 2 ||
      educationalAdmin.length < 2
    ) {
      res.status(400).json({
        error: 'يرجى استكمال البيانات الأساسية (الاسم، المدرسة، والإدارة التعليمية).',
      });
      return;
    }

    const track = settings.BACCALAUREATE_TRACKS.find((t) => t.id === trackId);
    if (!track || !track.fourthSubjectOptions.includes(fourthSubject)) {
      res.status(400).json({
        error: 'يرجى اختيار المسار الدراسي والمادة الرابعة المتاحة له بشكل صحيح.',
      });
      return;
    }

    if (paymentMethod !== 'VODAFONE_CASH' && paymentMethod !== 'INSTAPAY') {
      res.status(400).json({
        error: 'يرجى اختيار وسيلة الدفع (فودافون كاش أو إنستا باي).',
      });
      return;
    }

    let rawParticipants: unknown;
    let rawItems: unknown;
    try {
      rawParticipants = JSON.parse(String(req.body?.participants || '[]'));
      rawItems = JSON.parse(String(req.body?.items || '[]'));
    } catch {
      res.status(400).json({
        error: 'تنسيق بيانات المشاركين أو أبحاث الباكدج غير صالح.',
      });
      return;
    }

    const participantsCheck = validateAndSanitizeParticipants(
      participationMode,
      rawParticipants
    );
    if (participantsCheck.error || !participantsCheck.participants) {
      res.status(400).json({ error: participantsCheck.error });
      return;
    }

    const expectedSubjects = [
      ...settings.PACKAGE_MANDATORY_SUBJECTS,
      fourthSubject,
    ];

    if (!Array.isArray(rawItems) || rawItems.length !== expectedSubjects.length) {
      res.status(400).json({
        error: 'يجب استكمال بيانات الأبحاث الأربعة (3 مواد إجبارية + المادة الرابعة التخصصية).',
      });
      return;
    }

    const validatedItems: {
      subject: string;
      researchTitle: string;
      questions: string[];
    }[] = [];

    for (let i = 0; i < expectedSubjects.length; i += 1) {
      const expectedSubject = expectedSubjects[i];
      const candidate = (
        typeof rawItems[i] === 'object' && rawItems[i] !== null ? rawItems[i] : {}
      ) as Record<string, unknown>;

      const researchTitle =
        typeof candidate.researchTitle === 'string'
          ? candidate.researchTitle.trim()
          : '';
      if (researchTitle.length < 5) {
        res.status(400).json({
          error: `يرجى كتابة عنوان البحث لمادة (${expectedSubject}) بشكل كامل.`,
        });
        return;
      }

      if (
        !Array.isArray(candidate.questions) ||
        candidate.questions.length !== settings.QUESTIONS_COUNT
      ) {
        res.status(400).json({
          error: `يجب إدخال ${settings.QUESTIONS_COUNT} أسئلة بحثية لمادة (${expectedSubject}).`,
        });
        return;
      }

      const cleanedQuestions = candidate.questions.map((q) =>
        typeof q === 'string' ? q.trim() : ''
      );
      if (cleanedQuestions.some((q) => q.length < 6)) {
        res.status(400).json({
          error: `يرجى التأكد من كتابة جميع الأسئلة الخمسة لمادة (${expectedSubject}) بشكل واضح ومكتمل.`,
        });
        return;
      }

      validatedItems.push({
        subject: expectedSubject,
        researchTitle,
        questions: cleanedQuestions,
      });
    }

    let savedProof: { filename: string; mimeType: string; originalName: string };
    try {
      savedProof = saveValidatedProofFile(req.file);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر التحقق من ملف إثبات الدفع.';
      res.status(400).json({ error: msg });
      return;
    }

    const db = getDb();
    const createPkgTx = db.transaction(() => {
      const tempPkgCode = `TMP-PKG-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const pkgInsert = db
        .prepare(
          `INSERT INTO research_packages (
            package_code, user_id, student_name, school_name, educational_admin,
            track_id, track_label, fourth_subject, participation_mode, participants_json,
            payment_method, payment_amount_egp, proof_filename, proof_original_name,
            proof_mime_type, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
        )
        .run(
          tempPkgCode,
          req.user!.id,
          studentName,
          schoolName,
          educationalAdmin,
          track.id,
          track.label,
          fourthSubject,
          participationMode,
          JSON.stringify(participantsCheck.participants),
          paymentMethod,
          settings.PACKAGE_PRICE_EGP,
          savedProof.filename,
          savedProof.originalName,
          savedProof.mimeType
        );

      const packageId = Number(pkgInsert.lastInsertRowid);
      const packageCode = generatePackageCode(packageId);
      db.prepare('UPDATE research_packages SET package_code = ? WHERE id = ?').run(
        packageCode,
        packageId
      );

      for (let i = 0; i < validatedItems.length; i += 1) {
        const item = validatedItems[i];
        const tempRef = `TMP-${Date.now()}-${packageId}-${i}-${Math.floor(Math.random() * 10000)}`;
        const childInsert = db
          .prepare(
            `INSERT INTO research_requests (
              reference_code, user_id, package_id, track_label, student_name, school_name,
              educational_admin, subject, research_title, participation_mode, participants_json,
              questions_json, payment_method, payment_amount_egp, proof_filename,
              proof_original_name, proof_mime_type, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
          )
          .run(
            tempRef,
            req.user!.id,
            packageId,
            track.label,
            studentName,
            schoolName,
            educationalAdmin,
            item.subject,
            item.researchTitle,
            participationMode,
            JSON.stringify(participantsCheck.participants),
            JSON.stringify(item.questions),
            paymentMethod,
            0,
            savedProof.filename,
            savedProof.originalName,
            savedProof.mimeType
          );

        const childId = Number(childInsert.lastInsertRowid);
        const refCode = generateReferenceCode(childId);
        db.prepare('UPDATE research_requests SET reference_code = ? WHERE id = ?').run(
          refCode,
          childId
        );
      }

      const createdPkg = db
        .prepare('SELECT * FROM research_packages WHERE id = ?')
        .get(packageId) as DbResearchPackage;
      const createdChildren = db
        .prepare('SELECT * FROM research_requests WHERE package_id = ? ORDER BY id ASC')
        .all(packageId) as DbResearchRequest[];

      return serializePackageRow(createdPkg, createdChildren);
    });

    const createdPackage = createPkgTx();
    res.status(201).json({ package: createdPackage });
  }
);

router.post(
  '/',
  requireAuth,
  proofUpload.single('proof'),
  (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    if (!req.file) {
      res.status(400).json({
        error: `يجب إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${settings.RESEARCH_PRICE_EGP} جنيه مصري قبل إرسال الطلب.`,
      });
      return;
    }

    const studentName =
      typeof req.body?.studentName === 'string' ? req.body.studentName.trim() : '';
    const schoolName =
      typeof req.body?.schoolName === 'string' ? req.body.schoolName.trim() : '';
    const educationalAdmin =
      typeof req.body?.educationalAdmin === 'string'
        ? req.body.educationalAdmin.trim()
        : '';
    const subject =
      typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    const researchTitle =
      typeof req.body?.researchTitle === 'string'
        ? req.body.researchTitle.trim()
        : '';
    const participationMode = String(req.body?.participationMode || '');
    const paymentMethod = req.body?.paymentMethod;

    if (
      studentName.length < 3 ||
      schoolName.length < 2 ||
      educationalAdmin.length < 2 ||
      subject.length < 2 ||
      researchTitle.length < 5
    ) {
      res.status(400).json({
        error: 'يرجى استكمال كافة البيانات الأساسية للبحث (الاسم، المدرسة، الإدارة، المادة، وعنوان البحث).',
      });
      return;
    }

    if (paymentMethod !== 'VODAFONE_CASH' && paymentMethod !== 'INSTAPAY') {
      res.status(400).json({
        error: 'يرجى اختيار وسيلة الدفع (فودافون كاش أو إنستا باي).',
      });
      return;
    }

    let rawQuestions: unknown;
    let rawParticipants: unknown;
    try {
      rawQuestions = JSON.parse(String(req.body?.questions || '[]'));
      rawParticipants = JSON.parse(String(req.body?.participants || '[]'));
    } catch {
      res.status(400).json({ error: 'تنسيق الأسئلة أو المشاركين غير صالح.' });
      return;
    }

    if (
      !Array.isArray(rawQuestions) ||
      rawQuestions.length !== settings.QUESTIONS_COUNT
    ) {
      res.status(400).json({
        error: `يجب إدخال ${settings.QUESTIONS_COUNT} أسئلة بحثية مرتبطة بعنوان البحث.`,
      });
      return;
    }

    const questions = rawQuestions.map((q) =>
      typeof q === 'string' ? q.trim() : ''
    );
    if (questions.some((q) => q.length < 6)) {
      res.status(400).json({
        error: 'يرجى التأكد من كتابة جميع الأسئلة الخمسة بشكل واضح ومكتمل.',
      });
      return;
    }

    const participantsCheck = validateAndSanitizeParticipants(
      participationMode,
      rawParticipants
    );
    if (participantsCheck.error || !participantsCheck.participants) {
      res.status(400).json({ error: participantsCheck.error });
      return;
    }

    let savedProof: { filename: string; mimeType: string; originalName: string };
    try {
      savedProof = saveValidatedProofFile(req.file);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر التحقق من ملف إثبات الدفع.';
      res.status(400).json({ error: msg });
      return;
    }

    const db = getDb();
    const createTx = db.transaction(() => {
      const tempRef = `TMP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const insertInfo = db
        .prepare(
          `INSERT INTO research_requests (
            reference_code, user_id, student_name, school_name, educational_admin,
            subject, research_title, participation_mode, participants_json, questions_json,
            payment_method, payment_amount_egp, proof_filename, proof_original_name,
            proof_mime_type, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
        )
        .run(
          tempRef,
          req.user!.id,
          studentName,
          schoolName,
          educationalAdmin,
          subject,
          researchTitle,
          participationMode,
          JSON.stringify(participantsCheck.participants),
          JSON.stringify(questions),
          paymentMethod,
          settings.RESEARCH_PRICE_EGP,
          savedProof.filename,
          savedProof.originalName,
          savedProof.mimeType
        );

      const newId = Number(insertInfo.lastInsertRowid);
      const referenceCode = generateReferenceCode(newId);
      db.prepare('UPDATE research_requests SET reference_code = ? WHERE id = ?').run(
        referenceCode,
        newId
      );

      return db
        .prepare('SELECT * FROM research_requests WHERE id = ?')
        .get(newId) as DbResearchRequest;
    });

    const createdRow = createTx();
    res.status(201).json({ request: serializeRequestRow(createdRow) });
  }
);

router.get('/my', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const standaloneRows = db
    .prepare(
      `SELECT * FROM research_requests
       WHERE user_id = ? AND package_id IS NULL
       ORDER BY created_at DESC, id DESC`
    )
    .all(req.user!.id) as DbResearchRequest[];

  const packageRows = db
    .prepare(
      `SELECT * FROM research_packages
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(req.user!.id) as DbResearchPackage[];

  const childRows = db
    .prepare(
      `SELECT * FROM research_requests
       WHERE user_id = ? AND package_id IS NOT NULL
       ORDER BY id ASC`
    )
    .all(req.user!.id) as DbResearchRequest[];

  const childrenByPackage = new Map<number, DbResearchRequest[]>();
  for (const child of childRows) {
    if (!child.package_id) continue;
    const list = childrenByPackage.get(child.package_id) || [];
    list.push(child);
    childrenByPackage.set(child.package_id, list);
  }

  res.json({
    requests: standaloneRows.map(serializeRequestRow),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [])
    ),
  });
});

router.get(
  '/packages/:id/proof',
  requireAuth,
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

    if (req.user!.role !== 'ADMIN' && pkg.user_id !== req.user!.id) {
      res.status(403).json({ error: 'غير مصرح لك بعرض هذا الملف.' });
      return;
    }

    try {
      const filePath = resolveSafeProofPath(pkg.proof_filename);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'ملف إثبات الدفع غير موجود على الخادم.' });
        return;
      }

      res.setHeader('Content-Type', pkg.proof_mime_type);
      res.setHeader(
        'Content-Disposition',
        `inline; filename*=UTF-8''${encodeURIComponent(pkg.proof_original_name)}`
      );
      fs.createReadStream(filePath).pipe(res);
    } catch {
      res.status(400).json({ error: 'تعذر الوصول إلى ملف إثبات الدفع.' });
    }
  }
);

router.get('/:id/proof', requireAuth, (req: AuthenticatedRequest, res) => {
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

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بعرض هذا الملف.' });
    return;
  }

  try {
    const filePath = resolveSafeProofPath(row.proof_filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'ملف إثبات الدفع غير موجود على الخادم.' });
      return;
    }

    res.setHeader('Content-Type', row.proof_mime_type);
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(row.proof_original_name)}`
    );
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.status(400).json({ error: 'تعذر الوصول إلى ملف إثبات الدفع.' });
  }
});

router.get('/:id/pdf', requireAuth, (req: AuthenticatedRequest, res) => {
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

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا البحث.' });
    return;
  }

  if (row.status !== 'COMPLETED' || !row.pdf_filename) {
    res.status(403).json({
      error: 'لا يمكن تحميل البحث قبل اعتماد الدفع واكتمال إعداد ملف PDF.',
    });
    return;
  }

  try {
    const filePath = resolveSafePdfPath(row.pdf_filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'ملف PDF غير موجود على الخادم.' });
      return;
    }

    const downloadName = `${settings.PLATFORM_NAME}-${row.reference_code}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="bakaloria-${row.reference_code}.pdf"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.status(400).json({ error: 'تعذر تحميل ملف البحث.' });
  }
});

export default router;
