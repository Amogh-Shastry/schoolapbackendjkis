# JKIS API — J K International School backend

Node + TypeScript (Express 5, Drizzle ORM) API for the J K International School app.
Owns the **Neon PostgreSQL** connection and enforces auth, RBAC, multi-tenant isolation,
and all business logic. The mobile app talks to this over HTTPS.

## Run locally
```bash
npm install
# create .env with DATABASE_URL, JWT_SECRET (see below)
npm run db:push     # create tables on Neon (one-time)
npm run db:seed     # load demo data (one-time)
npm run dev         # http://localhost:4000  · health: /api/health
```

## Deploy on Render (Node web service)
- **Build command:** `npm install`
- **Start command:** `npm start`   (runs `tsx src/index.ts`)
- **Health check path:** `/api/health`
- Render injects `PORT`; the server reads `process.env.PORT`.

### Environment variables
| Key | Value |
|-----|-------|
| `DATABASE_URL` | your Neon connection string (`postgresql://…neon.tech/neondb?sslmode=require`) |
| `JWT_SECRET` | a long random string (≥ 32 chars) |
| `JWT_EXPIRES_IN` | `7d` |
| `DEMO_MODE` | `true` (demo OTP `123456`) or `false` for production |
| `NODE_ENV` | `production` |
| `CORS_ORIGINS` | leave empty to allow all |

The database lives in Neon, so once `DATABASE_URL` is set the deployed server has all data
(no re-seed needed). Demo login: `admin@jkis.edu.in` / `password123`.

## Tests
```bash
DISABLE_RATE_LIMIT=true npm run dev   # in one terminal
npm run test:full                      # 143 cases   |  npm run test:e2e  (90)  |  npm run test:stress
```
