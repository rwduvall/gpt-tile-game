import { describe, expect, it } from 'vitest';
import { InMemoryGameRepository } from '../repositories/InMemoryGameRepository.js';
import {
  ROOM_IDLE_TTL_MS,
  RoomManager,
  RoomManagerError,
} from '../roomManager.js';

describe('room manager', () => {
  it('uses an unpredictable invite ID, validates names, and expires idle rooms', () => {
    let now = 100;
    const repository = new InMemoryGameRepository();
    const manager = new RoomManager({ repository, now: () => now });
    const grant = manager.createRoom('  Host Name  ', 'connection-1');
    const room = grant.room;
    expect(room.roomId).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(room.seats[0].displayName).toBe('Host Name');
    expect(grant.recoveryCode).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/);
    expect(JSON.stringify(room)).not.toContain(grant.recoveryCode);
    expect(() => manager.createRoom('  ', 'connection-2')).toThrow(
      /Display name/,
    );
    manager.disconnect('connection-1');
    now += ROOM_IDLE_TTL_MS + 1;
    expect(manager.cleanupExpired(now)).toEqual([room.roomId]);
    expect(repository.get(room.roomId)).toBeUndefined();
  });

  it('does not expose bag order or server-only connection identifiers in public snapshots', () => {
    const manager = new RoomManager({
      repository: new InMemoryGameRepository(),
      random: () => 0,
    });
    const { room } = manager.createRoom('Host', 'connection-1');
    const publicState = manager.snapshot(room);
    expect(publicState.game).toBeNull();
    expect(JSON.stringify(publicState)).not.toContain('connection-1');
    expect(JSON.stringify(publicState)).not.toContain('recoveryCode');
  });

  it('expires recovery authority together with an idle room', () => {
    let now = 0;
    const repository = new InMemoryGameRepository();
    const manager = new RoomManager({ repository, now: () => now });
    const grant = manager.createRoom('Host', 'connection-1');
    now = ROOM_IDLE_TTL_MS + 1;
    try {
      manager.recoverSeat(
        grant.room.roomId,
        grant.recoveryCode,
        'connection-2',
        '127.0.0.1',
      );
      throw new Error('Expected recovery to fail for an expired room.');
    } catch (error) {
      expect(error).toBeInstanceOf(RoomManagerError);
      expect((error as RoomManagerError).code).toBe('ROOM_NOT_FOUND');
    }
    expect(repository.get(grant.room.roomId)).toBeUndefined();
  });
});
