import { Router } from 'express';
import { sql, eq, and, gte, desc } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import {
  students,
  attendance,
  feeInvoices,
  feePayments,
  leads,
  announcements,
} from '../db/schema.js';
import { ah } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

/** GET /api/dashboard/overview */
router.get(
  '/overview',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const today = new Date().toISOString().slice(0, 10);

    // total active students
    const [{ count: totalStudents }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(students)
      .where(and(eq(students.schoolId, schoolId), eq(students.status, 'active')));

    // attendance today by status
    const attToday = await db
      .select({ status: attendance.status, count: sql<number>`count(*)::int` })
      .from(attendance)
      .where(and(eq(attendance.schoolId, schoolId), eq(attendance.date, today)))
      .groupBy(attendance.status);
    const present = attToday.find((r) => r.status === 'present')?.count ?? 0;
    const absent = attToday.find((r) => r.status === 'absent')?.count ?? 0;
    const late = attToday.find((r) => r.status === 'late')?.count ?? 0;
    const marked = attToday.reduce((a, r) => a + r.count, 0);

    // fee collection this month + pending
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const [{ collected }] = await db
      .select({ collected: sql<string>`coalesce(sum(${feePayments.amount}),0)::text` })
      .from(feePayments)
      .where(
        and(
          eq(feePayments.schoolId, schoolId),
          gte(feePayments.paidAt, monthStart)
        )
      );
    const [{ pending }] = await db
      .select({
        pending: sql<string>`coalesce(sum(${feeInvoices.amount} - ${feeInvoices.paidAmount}),0)::text`,
      })
      .from(feeInvoices)
      .where(eq(feeInvoices.schoolId, schoolId));

    // admissions this month = leads that reached the 'enrolled' stage this month
    const [{ count: admissions }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(leads)
      .where(and(eq(leads.schoolId, schoolId), eq(leads.stage, 'enrolled'), gte(leads.createdAt, monthStart)));
    // new inquiries this month (separate, accurate metric)
    const [{ count: newInquiries }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(leads)
      .where(and(eq(leads.schoolId, schoolId), gte(leads.createdAt, monthStart)));

    // attendance trend last 6 school days (% present)
    const trendRows = await pool.query(
      `SELECT date::text AS date,
              round(100.0 * sum(case when status='present' then 1 else 0 end) / nullif(count(*),0), 1) AS pct
       FROM attendance
       WHERE school_id = $1
       GROUP BY date
       ORDER BY date DESC
       LIMIT 6`,
      [schoolId]
    );
    const attendanceTrend = trendRows.rows
      .reverse()
      .map((r) => ({ date: r.date, pct: Number(r.pct) }));

    // fee trend last 6 months
    const feeTrendRows = await pool.query(
      `SELECT to_char(date_trunc('month', paid_at), 'Mon ''YY') AS month,
              sum(amount)::text AS total
       FROM fee_payments
       WHERE school_id = $1
       GROUP BY date_trunc('month', paid_at)
       ORDER BY date_trunc('month', paid_at) DESC
       LIMIT 6`,
      [schoolId]
    );
    const feeTrend = feeTrendRows.rows.reverse();

    res.json({
      totalStudents,
      attendance: { present, absent, late, marked, total: totalStudents },
      fees: { collectedThisMonth: Number(collected), pending: Number(pending) },
      admissionsThisMonth: admissions,
      newInquiriesThisMonth: newInquiries,
      attendanceTrend,
      feeTrend,
    });
  })
);

/** GET /api/dashboard/announcements */
router.get(
  '/announcements',
  ah(async (req, res) => {
    const list = await db
      .select()
      .from(announcements)
      .where(eq(announcements.schoolId, req.user!.schoolId!))
      .orderBy(desc(announcements.createdAt))
      .limit(10);
    res.json(list);
  })
);

export default router;
