import { Router } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, schools } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { signToken, comparePassword } from '../lib/auth.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const publicUser = (u: typeof users.$inferSelect) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  avatarUrl: u.avatarUrl,
  schoolId: u.schoolId,
});

/** POST /api/auth/login */
router.post(
  '/login',
  ah(async (req, res) => {
    const { email, password } = z
      .object({ email: z.string().email(), password: z.string().min(1) })
      .parse(req.body);

    const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
    if (!user) throw new HttpError(401, 'No account found for this email');

    const ok = await comparePassword(password, user.passwordHash);
    if (!ok) throw new HttpError(401, 'Incorrect password');

    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = signToken({ sub: user.id, role: user.role, schoolId: user.schoolId });
    res.json({ token, user: publicUser(user) });
  })
);

/**
 * OTP store — single-use, time-limited, attempt-limited codes kept server-side.
 * In-memory for a single instance; swap for Redis when running multiple instances.
 * In DEMO_MODE the code is fixed to '123456' and returned to the client for easy testing;
 * in production a random code is generated and delivered out-of-band (SMS), never returned.
 */
const DEMO_MODE = process.env.DEMO_MODE === 'true'; // safe-by-default: only the literal 'true' enables it
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_STORE_CAP = 10000;
const otpStore = new Map<string, { code: string; expires: number; attempts: number }>();
const randomOtp = () => String(Math.floor(100000 + Math.random() * 900000));

/** POST /api/auth/otp/request */
router.post(
  '/otp/request',
  ah(async (req, res) => {
    const { phone } = z.object({ phone: z.string().min(6).max(30) }).parse(req.body);
    // sweep expired entries; cap the in-memory store to bound memory under abuse
    if (otpStore.size > OTP_STORE_CAP) {
      const now = Date.now();
      for (const [k, v] of otpStore) if (v.expires < now) otpStore.delete(k);
      if (otpStore.size > OTP_STORE_CAP) otpStore.clear();
    }
    const code = DEMO_MODE ? '123456' : randomOtp();
    otpStore.set(phone, { code, expires: Date.now() + OTP_TTL_MS, attempts: 0 });
    // In production this is where an SMS provider (MSG91/Twilio) would be invoked.
    res.json({ sent: true, ...(DEMO_MODE ? { devCode: code, hint: 'Demo build: use 123456.' } : {}) });
  })
);

/** POST /api/auth/otp/verify */
router.post(
  '/otp/verify',
  ah(async (req, res) => {
    const { phone, otp } = z
      .object({ phone: z.string().min(6).max(30), otp: z.string().regex(/^\d{6}$/) })
      .parse(req.body);

    const entry = otpStore.get(phone);
    if (!entry || entry.expires < Date.now()) {
      otpStore.delete(phone);
      throw new HttpError(401, 'OTP expired or not requested');
    }
    if (entry.attempts >= OTP_MAX_ATTEMPTS) {
      otpStore.delete(phone);
      throw new HttpError(429, 'Too many attempts, request a new code');
    }
    if (otp !== entry.code) {
      entry.attempts += 1;
      throw new HttpError(401, 'Invalid OTP');
    }
    otpStore.delete(phone); // single use

    const [user] = await db.select().from(users).where(eq(users.phone, phone));
    if (!user) throw new HttpError(404, 'No account linked to this phone');
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = signToken({ sub: user.id, role: user.role, schoolId: user.schoolId });
    res.json({ token, user: publicUser(user) });
  })
);

/** POST /api/auth/forgot — mock reset link */
router.post(
  '/forgot',
  ah(async (req, res) => {
    z.object({ email: z.string().email() }).parse(req.body);
    res.json({ sent: true, message: 'If the account exists, a reset link has been sent.' });
  })
);

/** GET /api/auth/schools — for school-selection screen */
router.get(
  '/schools',
  ah(async (_req, res) => {
    const list = await db.select().from(schools);
    res.json(list);
  })
);

/** GET /api/auth/me */
router.get(
  '/me',
  requireAuth,
  ah(async (req, res) => {
    const [user] = await db.select().from(users).where(eq(users.id, req.user!.sub));
    if (!user) throw new HttpError(404, 'User not found');
    res.json(publicUser(user));
  })
);

/** PATCH /api/auth/me — update own profile */
router.patch(
  '/me',
  requireAuth,
  ah(async (req, res) => {
    const body = z
      .object({
        name: z.string().min(1).optional(),
        phone: z.string().optional(),
        avatarUrl: z.string().optional(),
      })
      .parse(req.body);
    const [user] = await db.update(users).set(body).where(eq(users.id, req.user!.sub)).returning();
    res.json(publicUser(user));
  })
);

export default router;
