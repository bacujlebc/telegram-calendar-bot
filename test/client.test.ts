import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  withGoogleRetry,
  onCircuitOpen,
  getHealth,
  InvalidGrantError,
  CircuitOpenError,
  GoogleApiError,
  __resetCircuitForTests,
} from '../src/google/client.js';

beforeEach(() => {
  __resetCircuitForTests();
});

describe('withGoogleRetry circuit breaker', () => {
  it('trips the circuit and alerts on invalid_grant', async () => {
    const alert = vi.fn();
    onCircuitOpen(alert);
    const fn = vi.fn().mockRejectedValue({ response: { data: { error: 'invalid_grant' } } });

    await expect(withGoogleRetry('x', fn)).rejects.toBeInstanceOf(InvalidGrantError);
    expect(getHealth().calendarCircuitOpen).toBe(true);
    expect(getHealth().lastInvalidGrantAt).not.toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
    // invalid_grant is permanent — not retried
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('short-circuits subsequent calls once open', async () => {
    onCircuitOpen(vi.fn());
    await expect(
      withGoogleRetry('x', () => Promise.reject({ response: { data: { error: 'invalid_grant' } } })),
    ).rejects.toBeInstanceOf(InvalidGrantError);

    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withGoogleRetry('y', fn)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(fn).not.toHaveBeenCalled(); // never even attempted
  });

  it('retries a 503 then succeeds', async () => {
    vi.useFakeTimers();
    const fn = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce('ok');
    const p = withGoogleRetry('x', fn, 4);
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('does not retry a non-retryable 400', async () => {
    const fn = vi.fn().mockRejectedValue({ response: { status: 400, data: { error: 'bad' } } });
    await expect(withGoogleRetry('x', fn)).rejects.toBeInstanceOf(GoogleApiError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
