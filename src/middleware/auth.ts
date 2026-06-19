import type { Request, Response, NextFunction } from 'express';
import { verifyToken, type JwtPayload } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(new HttpError(401, 'Missing or invalid Authorization header'));
  }
  try {
    req.user = verifyToken(header.slice(7));
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired token'));
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Unauthorized'));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, 'Forbidden: insufficient role'));
    }
    next();
  };
}

/** Reusable role groups for authorization. */
export const STAFF = [
  'owner', 'principal', 'vice_principal', 'receptionist',
  'admission_counselor', 'accountant', 'librarian', 'transport_manager',
];
export const ADMISSIONS = ['owner', 'principal', 'vice_principal', 'admission_counselor', 'receptionist'];
export const FINANCE = ['owner', 'principal', 'accountant', 'receptionist'];
export const TEACHING = ['owner', 'principal', 'vice_principal', 'teacher'];
