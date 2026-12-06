import { getDb, type DbResearchRequest, type ParticipantRecord, type RequestStatus } from '../db.ts';
import { generateFullResearchPaper } from './aiResearch.ts';
import { renderArabicResearchPdf } from './pdfGenerator.ts';

const activeJobs = new Set<number>();
const activePackageJobs = new Set<number>();

export function isResearchGenerating(requestId: number): boolean {
  return activeJobs.has(requestId);
}

export function isPackageGenerating(packageId: number): boolean {
  return activePackageJobs.has(packageId);
}

export function syncParentPackageStatus(packageId: number): void {
  const db = getDb();
  const children = db
    .prepare('SELECT status FROM research_requests WHERE package_id = ?')
    .all(packageId) as { status: RequestStatus }[];

  if (children.length === 0) {
    return;
  }

  let nextStatus: RequestStatus = 'PENDING_PAYMENT_REVIEW';
  if (children.some((c) => c.status === 'GENERATING')) {
    nextStatus = 'GENERATING';
  } else if (children.every((c) => c.status === 'COMPLETED')) {
    nextStatus = 'COMPLETED';
  } else if (children.some((c) => c.status === 'FAILED')) {
    nextStatus = 'FAILED';
  } else if (children.every((c) => c.status === 'REJECTED')) {
    nextStatus = 'REJECTED';
  }

  if (nextStatus === 'COMPLETED') {
    db.prepare(
      `UPDATE research_packages
       SET status = 'COMPLETED',
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(packageId);
  } else {
    db.prepare(
      `UPDATE research_packages
       SET status = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextStatus, packageId);
  }
}

export async function runResearchGenerationJob(requestId: number): Promise<void> {
  if (activeJobs.has(requestId)) {
    return;
  }
  activeJobs.add(requestId);

  const db = getDb();
  let parentPackageId: number | null = null;

  try {
    const row = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(requestId) as DbResearchRequest | undefined;

    if (!row) {
      return;
    }

    parentPackageId = row.package_id ?? null;

    const participants = JSON.parse(row.participants_json) as ParticipantRecord[];
    const questions = JSON.parse(row.questions_json) as string[];

    let paper: Awaited<ReturnType<typeof generateFullResearchPaper>> | null = null;
    if (row.research_content_json) {
      try {
        const parsed = JSON.parse(row.research_content_json) as Awaited<
          ReturnType<typeof generateFullResearchPaper>
        >;
        if (parsed && Array.isArray(parsed.mabāhith) && parsed.mabāhith.length === 5) {
          paper = parsed;
        }
      } catch {
        paper = null;
      }
    }

    if (!paper) {
      paper = await generateFullResearchPaper({
        referenceCode: row.reference_code,
        studentName: row.student_name,
        schoolName: row.school_name,
        educationalAdmin: row.educational_admin,
        subject: row.subject,
        researchTitle: row.research_title,
        participationMode: row.participation_mode,
        participants,
        questions,
      });

      db.prepare(
        `UPDATE research_requests
         SET research_content_json = ?,
             word_count = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(JSON.stringify(paper), paper.totalWordCount, requestId);
    }

    const { pdfFilename, pageCount } = await renderArabicResearchPdf({
      referenceCode: row.reference_code,
      studentName: row.student_name,
      schoolName: row.school_name,
      educationalAdmin: row.educational_admin,
      subject: row.subject,
      researchTitle: row.research_title,
      participationMode: row.participation_mode,
      participants,
      questions,
      paper,
    });

    db.prepare(
      `UPDATE research_requests
       SET status = 'COMPLETED',
           research_content_json = ?,
           pdf_filename = ?,
           word_count = ?,
           page_count = ?,
           generation_error = NULL,
           completed_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      JSON.stringify(paper),
      pdfFilename,
      paper.totalWordCount,
      pageCount,
      requestId
    );
  } catch (err) {
    const { formatAiErrorArabic } = await import('./aiResearch.ts');
    const message = formatAiErrorArabic(err);

    db.prepare(
      `UPDATE research_requests
       SET status = 'FAILED',
           generation_error = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(message, requestId);
  } finally {
    activeJobs.delete(requestId);
    if (parentPackageId) {
      syncParentPackageStatus(parentPackageId);
    }
  }
}

export async function runPackageGenerationJob(packageId: number): Promise<void> {
  if (activePackageJobs.has(packageId)) {
    return;
  }
  activePackageJobs.add(packageId);

  const db = getDb();

  try {
    const children = db
      .prepare(
        `SELECT id, status FROM research_requests
         WHERE package_id = ?
         ORDER BY id ASC`
      )
      .all(packageId) as { id: number; status: RequestStatus }[];

    for (const child of children) {
      if (child.status === 'COMPLETED') {
        continue;
      }

      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             generation_error = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(child.id);

      await runResearchGenerationJob(child.id);
    }
  } finally {
    activePackageJobs.delete(packageId);
    syncParentPackageStatus(packageId);
  }
}
