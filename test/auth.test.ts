import { describe, it, expect } from 'vitest';
import { sign } from '@telegram-apps/init-data-node';
import { parseStartParam, verifyInitData, AuthError } from '../src/server/auth.js';
import { TEST_BOT_TOKEN } from './setup.js';

function makeInitData(startParam: string, authDate = new Date()): string {
  return sign(
    {
      user: { id: 7, first_name: 'Ana', username: 'ana' },
      start_param: startParam,
      chat_type: 'group',
    },
    TEST_BOT_TOKEN,
    authDate,
  );
}

describe('parseStartParam', () => {
  it('parses a create ref with a negative chat id', () => {
    expect(parseStartParam('c_-1001234567')).toEqual({ kind: 'create', chatId: -1001234567 });
  });
  it('parses an edit ref', () => {
    expect(parseStartParam('e_42')).toEqual({ kind: 'edit', surrogateId: 42 });
  });
  it('rejects missing ref', () => {
    expect(() => parseStartParam(undefined)).toThrow(AuthError);
  });
  it('rejects an unknown prefix', () => {
    expect(() => parseStartParam('x_1')).toThrow(AuthError);
  });
  it('rejects a non-numeric body', () => {
    expect(() => parseStartParam('c_abc')).toThrow(AuthError);
  });
});

describe('verifyInitData', () => {
  it('accepts valid initData and returns the trusted user + ref', () => {
    const ctx = verifyInitData(`tma ${makeInitData('c_-100')}`);
    expect(ctx.user.id).toBe(7);
    expect(ctx.user.username).toBe('ana');
    expect(ctx.startRef).toEqual({ kind: 'create', chatId: -100 });
  });

  it('rejects a missing Authorization header', () => {
    expect(() => verifyInitData(undefined)).toThrow(AuthError);
  });

  it('rejects a non-tma scheme', () => {
    expect(() => verifyInitData(`bearer ${makeInitData('c_-100')}`)).toThrow(AuthError);
  });

  it('rejects initData signed with the wrong token (forgery)', () => {
    const forged = sign(
      { user: { id: 1, first_name: 'X' }, start_param: 'c_-100' },
      'wrong-token',
      new Date(),
    );
    expect(() => verifyInitData(`tma ${forged}`)).toThrow(/signature invalid/);
  });

  it('rejects stale initData beyond the max age', () => {
    const old = makeInitData('c_-100', new Date(Date.now() - 7200 * 1000)); // 2h old, max 1h
    expect(() => verifyInitData(`tma ${old}`)).toThrow(/expired/);
  });

  it('rejects a tampered start_param (signature no longer matches)', () => {
    // Take valid initData, then swap the start_param in the raw string.
    const raw = makeInitData('c_-100');
    const tampered = raw.replace('c_-100', 'c_-999');
    expect(() => verifyInitData(`tma ${tampered}`)).toThrow(AuthError);
  });
});
