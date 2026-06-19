import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { HttpError } from './lib/http.js';

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import studentRoutes from './routes/students.js';
import admissionRoutes from './routes/admissions.js';
import attendanceRoutes from './routes/attendance.js';
import feeRoutes from './routes/fees.js';
import peopleRoutes from './routes/people.js';
import academicRoutes from './routes/academics.js';
import communicationRoutes from './routes/communication.js';
import meAppRoutes from './routes/me-app.js';
import messageRoutes from './routes/messages.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());

// CORS: allowlist via env (comma-separated). Default permissive for dev/Expo.
const ALLOWED = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(
  cors({
    origin: ALLOWED.length ? ALLOWED : true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  })
);
app.use(express.json({ limit: '1mb' }));

// Rate limiting (skipped under tests to avoid false 429s in the stress harness).
const RL_DISABLED = process.env.DISABLE_RATE_LIMIT === 'true';
const authLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests, slow down.' } });
const globalLimiter = rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests, slow down.' } });
if (!RL_DISABLED) {
  app.use('/api', globalLimiter);
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/otp', authLimiter);
  app.use('/api/auth/forgot', authLimiter);
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'SchoolOS API' }));

app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/admissions', admissionRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api', peopleRoutes); // /teachers, /parents
app.use('/api/academics', academicRoutes);
app.use('/api', communicationRoutes); // /notifications, /announcements, /leaves
app.use('/api/me', meAppRoutes);
app.use('/api/messages', messageRoutes);

// 404
app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));

// error handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: 'Validation failed', details: err.issues });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  // malformed JSON body → 400 (express.json throws SyntaxError with a body marker)
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: 'Malformed JSON body' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = Number(process.env.PORT) || 4000;
app.listen(PORT, () => {
  console.log(`SchoolOS API running on http://localhost:${PORT}`);
});
