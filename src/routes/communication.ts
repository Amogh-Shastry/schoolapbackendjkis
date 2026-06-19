import { Router } from 'express';
import { z } from 'zod';
import { and, eq, desc, sql, isNull, or } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import { notifications, announcements, leaveRequests, students } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, STAFF } from '../middleware/auth.js';
import { uuidOr404 } from '../lib/access.js';

const NOTICE_ROLES = [...STAFF, 'teacher'];

const router = Router();
router.use(requireAuth);

/* ---------------- Notifications ---------------- */
router.get(
  '/notifications',
  ah(async (req, res) => {
    const rows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.schoolId, req.user!.schoolId!),
          or(eq(notifications.userId, req.user!.sub), isNull(notifications.userId))!
        )
      )
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    const [{ unread }] = await db
      .select({ unread: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, req.user!.sub), eq(notifications.isRead, false)));
    res.json({ data: rows, unread });
  })
);

router.post(
  '/notifications/:id/read',
  ah(async (req, res) => {
    const updated = await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, uuidOr404(String(req.params.id), 'Notification')), eq(notifications.userId, req.user!.sub)))
      .returning({ id: notifications.id });
    if (updated.length === 0) throw new HttpError(404, 'Notification not found');
    res.json({ ok: true });
  })
);

router.post(
  '/notifications/read-all',
  ah(async (req, res) => {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.userId, req.user!.sub));
    res.json({ ok: true });
  })
);

/* ---------------- Announcements / broadcasts ---------------- */
router.get(
  '/announcements',
  ah(async (req, res) => {
    const rows = await db
      .select()
      .from(announcements)
      .where(eq(announcements.schoolId, req.user!.schoolId!))
      .orderBy(desc(announcements.createdAt));
    res.json(rows);
  })
);

router.post(
  '/announcements',
  requireRole(...NOTICE_ROLES),
  ah(async (req, res) => {
    const body = z
      .object({
        title: z.string().min(1).max(200),
        body: z.string().min(1).max(5000),
        audience: z.string().max(60).default('school'),
      })
      .parse(req.body);
    const schoolId = req.user!.schoolId!;
    const [created] = await db
      .insert(announcements)
      .values({ ...body, schoolId, createdBy: req.user!.sub })
      .returning();
    // Deliver the notice to every active user's notification center (fan-out).
    const delivered = await pool.query(
      `INSERT INTO notifications (school_id, user_id, type, title, body)
       SELECT $1, u.id, 'announcement', $2, $3
       FROM users u WHERE u.school_id = $1 AND u.is_active = true AND u.id <> $4`,
      [schoolId, body.title, body.body, req.user!.sub]
    );
    res.status(201).json({ ...created, deliveredTo: delivered.rowCount });
  })
);

/* ---------------- Leave requests ---------------- */
router.get(
  '/leaves',
  ah(async (req, res) => {
    // staff see the whole school's requests (approval inbox); others see only their own
    const isStaff = STAFF.includes(req.user!.role);
    const conds = [eq(leaveRequests.schoolId, req.user!.schoolId!)];
    if (!isStaff) conds.push(eq(leaveRequests.requestedBy, req.user!.sub));
    const rows = await db
      .select({
        id: leaveRequests.id,
        fromDate: leaveRequests.fromDate,
        toDate: leaveRequests.toDate,
        reason: leaveRequests.reason,
        status: leaveRequests.status,
        createdAt: leaveRequests.createdAt,
        studentName: students.firstName,
      })
      .from(leaveRequests)
      .leftJoin(students, eq(leaveRequests.studentId, students.id))
      .where(and(...conds))
      .orderBy(desc(leaveRequests.createdAt));
    res.json(rows);
  })
);

router.post(
  '/leaves',
  ah(async (req, res) => {
    const body = z
      .object({
        studentId: z.string().uuid().optional(),
        fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().min(1).max(2000),
      })
      .parse(req.body);
    if (body.toDate < body.fromDate) throw new HttpError(400, 'End date cannot be before start date');
    const [created] = await db
      .insert(leaveRequests)
      .values({
        ...body,
        schoolId: req.user!.schoolId!,
        requestedBy: req.user!.sub,
        status: 'pending',
      })
      .returning();
    res.status(201).json(created);
  })
);

router.patch(
  '/leaves/:id',
  requireRole(...STAFF),
  ah(async (req, res) => {
    const { status } = z
      .object({ status: z.enum(['pending', 'approved', 'rejected']) })
      .parse(req.body);
    const [updated] = await db
      .update(leaveRequests)
      .set({ status })
      .where(and(eq(leaveRequests.id, uuidOr404(String(req.params.id), 'Leave request')), eq(leaveRequests.schoolId, req.user!.schoolId!)))
      .returning();
    if (!updated) throw new HttpError(404, 'Leave request not found');
    res.json(updated);
  })
);

export default router;
