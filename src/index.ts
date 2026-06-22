import './loadEnv.js';
import { getConfig } from './config.js';
import { openDb } from './db/index.js';
import { createBot, publishCommandMenu } from './bot/bot.js';
import { createApp } from './server/app.js';
import { startScheduler } from './reminders/scheduler.js';
import { reconcilePending, reconcileActive, reconcileStaleGathering } from './sync/reconcile.js';
import { onCircuitOpen } from './google/client.js';
import { log } from './logger.js';

/**
 * Single always-on process: grammY long-polling + Express (Mini App + API) +
 * the reminder scheduler + periodic reconciliation. Must run as ONE instance —
 * the poller and scheduler are singletons.
 */

const RECONCILE_INTERVAL_MS = 10 * 60 * 1000; // periodic Google→DB drift repair

async function main(): Promise<void> {
  const cfg = getConfig(); // validates env; throws (and exits) on misconfig
  const db = openDb(cfg.DB_PATH);
  const bot = createBot(db);
  // grammY needs bot info (ctx.me) before processing updates / building menus.
  await bot.init();

  // Route invalid_grant alerts to the admin DM (Decision 21).
  onCircuitOpen(async (message) => {
    if (cfg.ADMIN_TELEGRAM_ID) {
      try {
        await bot.api.sendMessage(cfg.ADMIN_TELEGRAM_ID, message);
      } catch (err) {
        log.error('failed to DM admin about circuit', { err: String(err) });
      }
    } else {
      log.warn('ADMIN_TELEGRAM_ID unset — invalid_grant alert not delivered');
    }
  });
  if (!cfg.ADMIN_TELEGRAM_ID) {
    log.warn('ADMIN_TELEGRAM_ID is unset; operational alerts will only be logged.');
  }

  // HTTP server (Mini App static files + JSON API).
  const app = createApp(db, bot.api);
  const server = app.listen(cfg.PORT, () => log.info('http listening', { port: cfg.PORT }));

  // Self-heal any rows stuck pending from a prior crash.
  await reconcilePending(db).catch((err) => log.error('reconcilePending failed', { err: String(err) }));

  // Reminders + periodic reconciliation. The periodic pass also re-runs the
  // pending sweep so a create that failed mid-flight (Google ok, activation not)
  // self-heals within the interval rather than only at the next reboot.
  const stopScheduler = startScheduler(db, bot.api);
  const reconcileTimer = setInterval(() => {
    void reconcilePending(db).catch((err) => log.error('reconcilePending failed', { err: String(err) }));
    void reconcileActive(db).catch((err) => log.error('reconcileActive failed', { err: String(err) }));
    void reconcileStaleGathering(db, bot.api).catch((err) =>
      log.error('reconcileStaleGathering failed', { err: String(err) }),
    );
  }, RECONCILE_INTERVAL_MS);
  reconcileTimer.unref?.();

  await publishCommandMenu(bot).catch((err) => log.warn('setMyCommands failed', { err: String(err) }));

  // Long-polling. Resolves when the bot is stopped.
  void bot.start({
    onStart: (info) => log.info('bot started (long-polling)', { username: info.username }),
    drop_pending_updates: false,
  });

  const shutdown = async (signal: string): Promise<void> => {
    log.info('shutting down', { signal });
    clearInterval(reconcileTimer);
    stopScheduler();
    await bot.stop().catch(() => undefined);
    // Drain in-flight HTTP requests before closing the DB they may still use.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  log.error('fatal boot error', { err: err instanceof Error ? err.stack : String(err) });
  process.exit(1);
});
