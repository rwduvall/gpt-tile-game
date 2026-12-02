import type { GameRepository, GameRoom } from './GameRepository.js';

export class InMemoryGameRepository implements GameRepository {
  private readonly rooms = new Map<string, GameRoom>();

  get(roomId: string): GameRoom | undefined {
    return this.rooms.get(roomId);
  }

  create(room: GameRoom): void {
    if (this.rooms.has(room.roomId)) throw new Error('Room already exists.');
    this.rooms.set(room.roomId, room);
  }

  delete(roomId: string): boolean {
    return this.rooms.delete(roomId);
  }

  all(): GameRoom[] {
    return [...this.rooms.values()];
  }
}
