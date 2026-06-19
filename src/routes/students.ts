import { Router } from 'express';
import { z } from 'zod';
import { and, eq, ilike, or, sql, desc } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  students,
  classes,
  sections,
  parents,
  attendance,
  feeInvoices,
  medicalRecords,
  studentDocuments,
} from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, STAFF } from '../middleware/auth.js';
import { assertStudentAccess } from '../lib/access.js';

const router = Router();
router.use(requireAuth);

/** GET /api/students?search=&classId=&status=&page= — staff/teacher only */
router.get(
  '/',
  requireRole(...STAFF, 'teacher'),
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const { search, classId, status, page = '1', limit = '30' } = req.query as Record<string, string>;

    const conds = [eq(students.schoolId, schoolId)];
    if (status && !['active', 'inactive', 'alumni', 'transferred'].includes(status)) throw new HttpError(400, 'Invalid status');
    if (status) conds.push(eq(students.status, status as any));
    if (classId) {
      if (!z.string().uuid().safeParse(classId).success) throw new HttpError(400, 'Invalid classId');
      conds.push(eq(students.classId, classId));
    }
    if (search) {
      conds.push(
        or(
          ilike(students.firstName, `%${search}%`),
          ilike(students.lastName, `%${search}%`),
          ilike(students.admissionNo, `%${search}%`)
        )!
      );
    }

    const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
    const lim = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 30));

    const rows = await db
      .select({
        id: students.id,
        admissionNo: students.admissionNo,
        firstName: students.firstName,
        lastName: students.lastName,
        rollNo: students.rollNo,
        gender: students.gender,
        photoUrl: students.photoUrl,
        status: students.status,
        className: classes.name,
        sectionName: sections.name,
      })
      .from(students)
      .leftJoin(classes, eq(students.classId, classes.id))
      .leftJoin(sections, eq(students.sectionId, sections.id))
      .where(and(...conds))
      .orderBy(students.firstName)
      .limit(lim)
      .offset((pageNum - 1) * lim);

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(students)
      .where(and(...conds));

    res.json({ data: rows, total: count, page: pageNum, limit: lim });
  })
);

/** GET /api/students/:id — full 360 profile */
router.get(
  '/:id',
  ah(async (req, res) => {
    const id = String(req.params.id);
    await assertStudentAccess(id, req.user!); // tenant + ownership (parent→own child, student→self)
    const [row] = await db
      .select({
        student: students,
        className: classes.name,
        sectionName: sections.name,
      })
      .from(students)
      .leftJoin(classes, eq(students.classId, classes.id))
      .leftJoin(sections, eq(students.sectionId, sections.id))
      .where(eq(students.id, id));
    if (!row) throw new HttpError(404, 'Student not found');

    const parent = row.student.primaryParentId
      ? (await db.select().from(parents).where(eq(parents.id, row.student.primaryParentId)))[0]
      : null;

    // attendance summary (last 30 records)
    const attRows = await db
      .select({ status: attendance.status, count: sql<number>`count(*)::int` })
      .from(attendance)
      .where(eq(attendance.studentId, id))
      .groupBy(attendance.status);
    const attTotal = attRows.reduce((a, r) => a + r.count, 0);
    const presentCount = attRows.find((r) => r.status === 'present')?.count ?? 0;

    const invoices = await db
      .select()
      .from(feeInvoices)
      .where(eq(feeInvoices.studentId, id))
      .orderBy(desc(feeInvoices.createdAt));
    const feeDue = invoices.reduce((a, i) => a + (Number(i.amount) - Number(i.paidAmount)), 0);

    const [medical] = await db
      .select()
      .from(medicalRecords)
      .where(eq(medicalRecords.studentId, id));
    const documents = await db
      .select()
      .from(studentDocuments)
      .where(eq(studentDocuments.studentId, id));

    res.json({
      ...row.student,
      className: row.className,
      sectionName: row.sectionName,
      parent,
      attendance: {
        total: attTotal,
        present: presentCount,
        percent: attTotal ? Math.round((presentCount / attTotal) * 100) : 0,
        breakdown: attRows,
      },
      fees: { invoices, due: feeDue },
      medical: medical ?? null,
      documents,
    });
  })
);

/** POST /api/students */
router.post(
  '/',
  requireRole(...STAFF),
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const body = z
      .object({
        firstName: z.string().min(1).max(80),
        lastName: z.string().max(80).optional(),
        admissionNo: z.string().max(40).optional(),
        rollNo: z.string().max(20).optional(),
        classId: z.string().uuid().optional(),
        sectionId: z.string().uuid().optional(),
        gender: z.enum(['male', 'female', 'other']).optional(),
        dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD').optional(),
        bloodGroup: z.string().max(6).optional(),
        address: z.string().max(500).optional(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(students)
      .values({ ...body, schoolId, status: 'active', admissionDate: new Date().toISOString().slice(0, 10) })
      .returning();
    res.status(201).json(created);
  })
);

export default router;
