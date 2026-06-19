import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { eq, sql, desc } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import { feeInvoices, feePayments } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, FINANCE } from '../middleware/auth.js';
import { assertStudentAccess, assertSameSchool, uuidOr404 } from '../lib/access.js';

const router = Router();
router.use(requireAuth);

const isFinance = (role: string) => FINANCE.includes(role);

/** GET /api/fees/dashboard — finance staff only */
router.get(
  '/dashboard',
  requireRole(...FINANCE),
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const [agg] = await db
      .select({
        billed: sql<string>`coalesce(sum(${feeInvoices.amount}),0)::text`,
        collected: sql<string>`coalesce(sum(${feeInvoices.paidAmount}),0)::text`,
      })
      .from(feeInvoices)
      .where(eq(feeInvoices.schoolId, schoolId));

    const byStatus = await db
      .select({ status: feeInvoices.status, count: sql<number>`count(*)::int` })
      .from(feeInvoices)
      .where(eq(feeInvoices.schoolId, schoolId))
      .groupBy(feeInvoices.status);

    const billed = Number(agg.billed);
    const collected = Number(agg.collected);
    res.json({ billed, collected, pending: billed - collected, collectionRate: billed ? Math.round((collected / billed) * 100) : 0, byStatus });
  })
);

/** GET /api/fees/invoices?status= — finance staff only */
router.get(
  '/invoices',
  requireRole(...FINANCE),
  ah(async (req, res) => {
    const { status } = z.object({ status: z.string().optional() }).parse(req.query);
    const rows = await pool.query(
      `SELECT fi.*, st.first_name AS "firstName", st.last_name AS "lastName",
              st.admission_no AS "admissionNo", st.photo_url AS "photoUrl",
              c.name AS "className", sec.name AS "sectionName"
       FROM fee_invoices fi
       JOIN students st ON st.id = fi.student_id
       LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN sections sec ON sec.id = st.section_id
       WHERE fi.school_id = $1 ${status ? 'AND fi.status = $2' : ''}
       ORDER BY fi.due_date ASC NULLS LAST`,
      status ? [req.user!.schoolId, status] : [req.user!.schoolId]
    );
    res.json(rows.rows);
  })
);

/** GET /api/fees/overdue — finance staff only */
router.get(
  '/overdue',
  requireRole(...FINANCE),
  ah(async (req, res) => {
    const rows = await pool.query(
      `SELECT fi.*, st.first_name AS "firstName", st.last_name AS "lastName",
              c.name AS "className", sec.name AS "sectionName"
       FROM fee_invoices fi
       JOIN students st ON st.id = fi.student_id
       LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN sections sec ON sec.id = st.section_id
       WHERE fi.school_id = $1 AND fi.status = 'overdue'
       ORDER BY fi.due_date ASC`,
      [req.user!.schoolId]
    );
    res.json(rows.rows);
  })
);

/** GET /api/fees/invoice/:id — single invoice (finance, or the owning parent/student) */
router.get(
  '/invoice/:id',
  ah(async (req, res) => {
    const [inv] = await db.select().from(feeInvoices).where(eq(feeInvoices.id, uuidOr404(String(req.params.id), 'Invoice')));
    if (!inv) throw new HttpError(404, 'Invoice not found');
    assertSameSchool(inv.schoolId, req.user!, 'Invoice');
    if (!isFinance(req.user!.role)) await assertStudentAccess(inv.studentId, req.user!);

    const rows = await pool.query(
      `SELECT fi.*, st.first_name AS "firstName", st.last_name AS "lastName",
              st.admission_no AS "admissionNo", st.photo_url AS "photoUrl",
              c.name AS "className", sec.name AS "sectionName"
       FROM fee_invoices fi
       JOIN students st ON st.id = fi.student_id
       LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN sections sec ON sec.id = st.section_id
       WHERE fi.id = $1`,
      [inv.id]
    );
    res.json(rows.rows[0]);
  })
);

/** GET /api/fees/ledger/:studentId — staff/teacher (any in school) or the owning parent/student */
router.get(
  '/ledger/:studentId',
  ah(async (req, res) => {
    await assertStudentAccess(String(req.params.studentId), req.user!);
    const invoices = await db
      .select()
      .from(feeInvoices)
      .where(eq(feeInvoices.studentId, String(req.params.studentId)))
      .orderBy(desc(feeInvoices.createdAt));
    const payments = await db
      .select()
      .from(feePayments)
      .where(eq(feePayments.studentId, String(req.params.studentId)))
      .orderBy(desc(feePayments.paidAt));
    const due = invoices.reduce((a, i) => a + (Number(i.amount) - Number(i.paidAmount)), 0);
    res.json({ invoices, payments, due });
  })
);

/** POST /api/fees/collect — atomic, row-locked payment against an invoice. */
router.post(
  '/collect',
  ah(async (req, res) => {
    const body = z
      .object({
        invoiceId: z.string().uuid(),
        amount: z.number().positive().max(100_000_000),
        method: z.enum(['upi', 'card', 'cash', 'netbanking', 'razorpay', 'cheque']),
      })
      .parse(req.body);

    // Authorization: finance staff, or a parent/student paying their own invoice.
    const [pre] = await db.select().from(feeInvoices).where(eq(feeInvoices.id, body.invoiceId));
    if (!pre) throw new HttpError(404, 'Invoice not found');
    assertSameSchool(pre.schoolId, req.user!, 'Invoice');
    if (!isFinance(req.user!.role)) {
      if (req.user!.role === 'parent' || req.user!.role === 'student') {
        await assertStudentAccess(pre.studentId, req.user!);
      } else {
        throw new HttpError(403, 'Not allowed to collect fees');
      }
    }

    // Atomic read-modify-write with a row lock; recompute from the locked row.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query('SELECT * FROM fee_invoices WHERE id = $1 FOR UPDATE', [body.invoiceId]);
      const inv = rows[0];
      if (!inv) { await client.query('ROLLBACK'); throw new HttpError(404, 'Invoice not found'); }
      const total = Number(inv.amount);
      const already = Number(inv.paid_amount);
      const remaining = total - already;
      if (remaining <= 0) { await client.query('ROLLBACK'); throw new HttpError(400, 'Invoice is already fully paid'); }
      const applied = Math.min(body.amount, remaining); // clamp overpayment
      const newPaid = already + applied;
      const status = newPaid >= total ? 'paid' : 'partial';
      const receiptNo = `RCPT-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

      const ins = await client.query(
        `INSERT INTO fee_payments (invoice_id, student_id, school_id, amount, method, receipt_no, collected_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [inv.id, inv.student_id, inv.school_id, applied, body.method, receiptNo, req.user!.sub]
      );
      await client.query('UPDATE fee_invoices SET paid_amount = $1, status = $2 WHERE id = $3', [newPaid, status, inv.id]);
      await client.query('COMMIT');
      res.status(201).json({ payment: ins.rows[0], receiptNo, status, paidAmount: newPaid, applied, clamped: applied < body.amount });
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      throw e;
    } finally {
      client.release();
    }
  })
);

export default router;
