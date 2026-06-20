import { describe, it, expect } from 'vitest';
import { EMAIL_RE } from '../src/bot/commands.js';

describe('EMAIL_RE', () => {
  it('accepts ordinary emails', () => {
    expect(EMAIL_RE.test('alice@example.com')).toBe(true);
    expect(EMAIL_RE.test('a.b+tag@sub.example.co')).toBe(true);
  });

  it('rejects HTML-injection payloads (no markup can reach an HTML reply)', () => {
    expect(EMAIL_RE.test('a<a href="https://evil">x</a>@x.y')).toBe(false);
    expect(EMAIL_RE.test('a<b>@x.y')).toBe(false);
    expect(EMAIL_RE.test('a"@x.y')).toBe(false);
    expect(EMAIL_RE.test("a'@x.y")).toBe(false);
  });

  it('rejects obviously malformed input', () => {
    expect(EMAIL_RE.test('no-at-sign')).toBe(false);
    expect(EMAIL_RE.test('a@b')).toBe(false);
    expect(EMAIL_RE.test('a b@x.y')).toBe(false);
  });
});
