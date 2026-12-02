import { describe, expect, it } from 'vitest';
import {
  clientMessageSchema,
  PROTOCOL_VERSION,
  serverMessageSchema,
} from '../schemas.js';

describe('protocol schemas', () => {
  it('accepts supported commands with a version and request ID', () => {
    expect(
      clientMessageSchema.safeParse({
        v: PROTOCOL_VERSION,
        type: 'game.draft',
        requestId: 'request-1',
        roomId: 'abcdefghijklmnopqrstuvwx',
        expectedVersion: 4,
        payload: {
          source: { kind: 'factory', factoryIndex: 2 },
          color: 'teal',
          destination: { kind: 'pattern', row: 4 },
        },
      }).success,
    ).toBe(true);
  });

  it('rejects malformed destinations, unexpected fields, and unsupported protocol versions', () => {
    const base = {
      v: PROTOCOL_VERSION,
      type: 'game.draft',
      requestId: 'request-2',
      roomId: 'abcdefghijklmnopqrstuvwx',
      expectedVersion: 4,
      payload: {
        source: { kind: 'center' },
        color: 'blue',
        destination: { kind: 'pattern', row: 5 },
      },
    };
    expect(clientMessageSchema.safeParse(base).success).toBe(false);
    expect(clientMessageSchema.safeParse({ ...base, v: 2 }).success).toBe(
      false,
    );
    expect(
      clientMessageSchema.safeParse({
        ...base,
        payload: { ...base.payload, extra: true },
      }).success,
    ).toBe(false);
  });

  it('validates outbound snapshots and error codes', () => {
    expect(
      serverMessageSchema.safeParse({
        v: 1,
        type: 'request.rejected',
        requestId: 'request-3',
        serverTime: new Date().toISOString(),
        payload: {
          code: 'STALE_VERSION',
          message: 'Refresh.',
          currentVersion: 5,
        },
      }).success,
    ).toBe(true);
    expect(
      serverMessageSchema.safeParse({
        v: 1,
        type: 'request.rejected',
        requestId: 'request-4',
        serverTime: new Date().toISOString(),
        payload: { code: 'SOMETHING_ELSE', message: 'No.' },
      }).success,
    ).toBe(false);
  });
});
