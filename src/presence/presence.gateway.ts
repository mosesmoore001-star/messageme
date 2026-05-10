import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { UsersService } from '../users/users.service';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';

interface ActiveConnections {
  [userId: string]: Set<string>; // userId → set of socket IDs
}

@WebSocketGateway({
  cors: { origin: '*' },
  namespace: '/presence',
})
export class PresenceGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(PresenceGateway.name);

  /** In-process connection counter. In production replace with Redis. */
  private connections: ActiveConnections = {};

  /** Heartbeat timeout handles per socket */
  private heartbeatTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  private readonly HEARTBEAT_TIMEOUT_MS = 90_000; // 90 s

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
  ) {}

  // ─── Connection lifecycle ────────────────────────────────────────────────────

  async handleConnection(socket: Socket) {
    const userId = this.authenticate(socket);
    if (!userId) {
      socket.disconnect(true);
      return;
    }

    socket.data.userId = userId;

    // Track connection
    if (!this.connections[userId]) {
      this.connections[userId] = new Set();
    }
    this.connections[userId].add(socket.id);

    // First device connects → go ONLINE
    if (this.connections[userId].size === 1) {
      await this.usersService.setOnline(userId);
      this.broadcastPresence(userId, 'ONLINE', null);
      this.logger.log(`User ${userId} is now ONLINE`);
    }

    this.resetHeartbeat(socket);
  }

  async handleDisconnect(socket: Socket) {
    const userId: string | undefined = socket.data.userId;
    if (!userId) return;

    this.clearHeartbeat(socket.id);

    this.connections[userId]?.delete(socket.id);

    // Last device disconnects → go OFFLINE
    if (!this.connections[userId] || this.connections[userId].size === 0) {
      delete this.connections[userId];
      const lastSeen = new Date();
      await this.usersService.setOffline(userId);
      this.broadcastPresence(userId, 'OFFLINE', lastSeen);
      this.logger.log(`User ${userId} is now OFFLINE`);
    }
  }

  // ─── Heartbeat ───────────────────────────────────────────────────────────────

  @SubscribeMessage('heartbeat')
  handleHeartbeat(@ConnectedSocket() socket: Socket) {
    this.resetHeartbeat(socket);
    socket.emit('heartbeat_ack');
  }

  private resetHeartbeat(socket: Socket) {
    this.clearHeartbeat(socket.id);
    const timer = setTimeout(() => {
      this.logger.warn(`Heartbeat timeout for socket ${socket.id}, disconnecting.`);
      socket.disconnect(true);
    }, this.HEARTBEAT_TIMEOUT_MS);
    this.heartbeatTimers.set(socket.id, timer);
  }

  private clearHeartbeat(socketId: string) {
    const timer = this.heartbeatTimers.get(socketId);
    if (timer) {
      clearTimeout(timer);
      this.heartbeatTimers.delete(socketId);
    }
  }

  // ─── Subscribe to a user's presence ─────────────────────────────────────────

  @SubscribeMessage('subscribe_presence')
  async handleSubscribePresence(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { targetUserId: string },
  ) {
    const viewerId: string | null = socket.data.userId ?? null;
    const presence = await this.usersService.getPresence(data.targetUserId, viewerId);
    socket.emit('presence_snapshot', presence);
    // Join a room named after the target so future broadcasts reach this socket
    socket.join(`presence:${data.targetUserId}`);
  }

  // ─── Broadcast ───────────────────────────────────────────────────────────────

  private broadcastPresence(
    userId: string,
    status: 'ONLINE' | 'OFFLINE',
    lastSeen: Date | null,
  ) {
    this.server.to(`presence:${userId}`).emit('PRESENCE_UPDATED', {
      event: 'PRESENCE_UPDATED',
      userId,
      status,
      lastSeen: lastSeen?.toISOString() ?? null,
    });
  }

  // ─── Auth helper ─────────────────────────────────────────────────────────────

  private authenticate(socket: Socket): string | null {
    try {
      const token =
        (socket.handshake.auth?.token as string) ||
        (socket.handshake.headers?.authorization as string)?.replace('Bearer ', '');

      if (!token) return null;
      const payload = this.jwtService.verify(token, {
        secret: process.env.JWT_SECRET || 'super-secret-key',
      });
      return payload.sub as string;
    } catch {
      return null;
    }
  }
}
