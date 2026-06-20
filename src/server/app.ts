import express, { type Request, type Response, type NextFunction } from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { ZodError } from 'zod';
import type { Api } from 'grammy';
import type { DB } from '../db/index.js';
import { initDataAuth, AuthError } from './auth.js';
import { membersRouter } from './routes/members.js';
import { eventsRouter } from './routes/events.js';
import {
  ValidationError,
  UnregisteredSubmitterError,
  EventGoneError,
} from '../events/service.js';
import { InvalidLocalTimeError } from '../time.js';
import { EtagConflictError } from '../google/calendar.js';
import { CircuitOpenError, InvalidGrantError, getHealth } from '../google/client.js';
import { log } from '../logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// src/server → repo root → webapp
const WEBAPP_DIR = resolve(__dirname, '../../webapp');

/** Map a thrown error to an HTTP status + client-safe message. */
function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;

  if (err instanceof AuthError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues.map((i) => i.message).join('; ') });
    return;
  }
  if (err instanceof ValidationError || err instanceof InvalidLocalTimeError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof UnregisteredSubmitterError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof EventGoneError) {
    res.status(410).json({ error: err.message });
    return;
  }
  if (err instanceof EtagConflictError) {
    res.status(409).json({ error: 'The event changed while you were editing. Please retry.' });
    return;
  }
  if (err instanceof CircuitOpenError || err instanceof InvalidGrantError) {
    res
      .status(503)
      .json({ error: 'Calendar is temporarily unavailable (re-authorization needed).' });
    return;
  }

  log.error('unhandled API error', { err: err instanceof Error ? err.stack : String(err) });
  res.status(500).json({ error: 'Internal error' });
}

export function createApp(db: DB, api: Api): express.Express {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  // Liveness + Google auth health (no secrets).
  app.get('/health', (_req, res) => {
    res.json({ ok: true, google: getHealth() });
  });

  // Authenticated JSON API. initData is verified on every request.
  const api404 = (_req: Request, res: Response) => res.status(404).json({ error: 'Not found' });
  app.use('/api', initDataAuth, membersRouter(db, api), eventsRouter(db, api), api404);

  // Static Mini App. Served after /api so API paths win.
  app.use(express.static(WEBAPP_DIR, { index: 'index.html', extensions: ['html'] }));

  app.use(errorHandler);
  return app;
}
