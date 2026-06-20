import { existsSync } from 'node:fs';

/**
 * Side-effect import: load a local `.env` into process.env if present, using the
 * Node built-in (no dependency). In production the platform injects real env
 * vars and there is no file — that's fine, we silently skip.
 *
 * Import this BEFORE anything that reads config, e.g. as the first import in
 * the process entrypoint.
 */
const envPath = process.env.ENV_FILE ?? '.env';
if (existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Malformed or unreadable .env — fall back to the ambient environment.
  }
}
