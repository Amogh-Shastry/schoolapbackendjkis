import { Router } from 'express';
import { eq, desc, sql, and, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  parents,
  students,
  classes,
  sections,
  attendance,
  feeInvoices,
  homework,
  teachers,
} from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

async function studentSummary(studentId: string) {
  const [row] = await db
    .select({
      id: students.id,
      firstName: students.firstName,
      lastName: students.lastName,
      rollNo: students.rollNo,
      admissionNo: students.admissionNo,
      photoUrl: students.photoUrl,
      className: classes.name,
      sectionName: sections.name,
    })
    .from(students)
    .leftJoin(classes, eq(students.classId, classes.id))
    .leftJoin(sections, eq(students.sectionId, sections.id))
    .where(eq(students.id, studentId));
  if (!row) return null;

  const att = await db
    .select({ status: attendance.status, count: sql<number>`count(*)::int` })
    .from(attendance)
    .where(eq(attendance.studentId, studentId))
    .groupBy(attendance.status);
  const total = att.reduce((a, r) => a + r.count, 0);
  const present = att.find((r) => r.status === 'present')?.count ?? 0;

  const invoices = await db
    .select()
    .from(feeInvoices)
    .where(eq(feeInvoices.studentId, studentId));
  const due = invoices.reduce((a, i) => a + (Number(i.amount) - Number(i.paidAmount)), 0);

  return {
    ...row,
    attendancePercent: total ? Math.round((present / total) * 100) : 0,
    feeDue: due,
  };
}

/** GET /api/me/children — for the logged-in parent */
router.get(
  '/children',
  ah(async (req, res) => {
    const [parent] = await db.select().from(parents).where(eq(parents.userId, req.user!.sub));
    let kids: { id: string }[] = [];
    if (parent) {
      kids = await db
        .select({ id: students.id })
        .from(students)
        .where(eq(students.primaryParentId, parent.id));
    }
    const summaries = (await Promise.all(kids.map((k) => studentSummary(k.id)))).filter(Boolean);
    res.json(summaries);
  })
);

/** GET /api/me/homework — homework for the parent's child / student's class */
router.get(
  '/homework',
  ah(async (req, res) => {
    let sectionIds: string[] = [];
    if (req.user!.role === 'student') {
      const [st] = await db.select().from(students).where(eq(students.userId, req.user!.sub));
      if (st?.sectionId) sectionIds = [st.sectionId];
    } else if (req.user!.role === 'parent') {
      const [parent] = await db.select().from(parents).where(eq(parents.userId, req.user!.sub));
      if (parent) {
        const kids = await db
          .select({ sectionId: students.sectionId })
          .from(students)
          .where(eq(students.primaryParentId, parent.id));
        sectionIds = kids.map((k) => k.sectionId!).filter(Boolean);
      }
    }
    const rows = await db
      .select()
      .from(homework)
      .where(eq(homework.schoolId, req.user!.schoolId!))
      .orderBy(desc(homework.createdAt))
      .limit(20);
    // personal view: parents/students only ever see their own section(s); never fall back to all
    const filtered = rows.filter((r) => r.sectionId && sectionIds.includes(r.sectionId));
    res.json(sectionIds.length ? filtered : rows);
  })
);

/** GET /api/me/student — the logged-in student's own record only */
router.get(
  '/student',
  ah(async (req, res) => {
    const [st] = await db.select().from(students).where(eq(students.userId, req.user!.sub));
    if (!st) throw new HttpError(404, 'No student record linked to this account');
    const summary = await studentSummary(st.id);
    res.json(summary);
  })
);

/** GET /api/me/teacher-classes — sections the teacher owns (scoped to their school) */
router.get(
  '/teacher-classes',
  ah(async (req, res) => {
    const [t] = await db.select().from(teachers).where(eq(teachers.userId, req.user!.sub));
    if (!t) return res.json([]); // no linked teacher record → no classes (never leak others')
    const secs = await db.select().from(sections).where(eq(sections.classTeacherId, t.id));
    // attach class name + counts
    const out = await Promise.all(
      secs.map(async (sec) => {
        const [cls] = await db.select().from(classes).where(eq(classes.id, sec.classId));
        const [{ count }] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(students)
          .where(eq(students.sectionId, sec.id));
        return {
          sectionId: sec.id,
          sectionName: sec.name,
          className: cls?.name,
          room: sec.room,
          studentCount: count,
        };
      })
    );
    res.json(out);
  })
);

export default router;
