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
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import { MessagingService } from './messaging.service';

interface ActiveSockets {
  [userId: string]: Set<string>;
}

@WebSocketGateway({
  cors: { origin: '*' },
  namespace: '/messaging',
})
export class MessagingGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(MessagingGateway.name);
  
  // Track connections per user
  private connections: ActiveSockets = {};

  // Track typing status per conversation
  private typingTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  constructor(
    private readonly jwtService: JwtService,
    private readonly messagingService: MessagingService,
  ) {}

  async handleConnection(socket: Socket) {
    const userId = this.authenticate(socket);
    if (!userId) {
      socket.disconnect(true);
      return;
    }

    socket.data.userId = userId;

    if (!this.connections[userId]) {
      this.connections[userId] = new Set();
    }
    this.connections[userId].add(socket.id);
    this.logger.log(`User ${userId} connected to messaging gateway`);
  }

  async handleDisconnect(socket: Socket) {
    const userId: string | undefined = socket.data.userId;
    if (!userId) return;

    this.connections[userId]?.delete(socket.id);
    if (this.connections[userId]?.size === 0) {
      delete this.connections[userId];
    }
    this.logger.log(`User ${userId} disconnected from messaging gateway`);
  }

  @SubscribeMessage('SEND_MESSAGE')
  async handleSendMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { conversationId: string; clientMessageId: string; text: string },
  ) {
    const senderId = socket.data.userId;
    
    // Save to DB
    const message = await this.messagingService.saveMessage(
      data.conversationId,
      senderId,
      data.text,
    );

    const newMsgEvent = {
      event: 'NEW_MESSAGE',
      data: {
        messageId: message.id,
        conversationId: data.conversationId,
        senderId,
        text: data.text,
        timestamp: message.createdAt.toISOString(),
      },
    };

    // Find other participants and emit to them
    const participants = await this.messagingService.getConversationParticipants(data.conversationId);
    
    for (const p of participants) {
      if (p.userId !== senderId) {
        // Send to all their connected sockets
        const targetSockets = this.connections[p.userId];
        if (targetSockets && targetSockets.size > 0) {
          targetSockets.forEach((socketId) => {
            this.server.to(socketId).emit('NEW_MESSAGE', newMsgEvent.data);
          });
          
          // Since it was delivered over websocket instantly, mark as delivered
          await this.messagingService.markMessageDelivered(message.id, p.userId);
          
          // Notify sender it was delivered
          const deliveryEvent = {
            messageId: message.id,
            userId: p.userId,
          };
          socket.emit('MESSAGE_DELIVERED', deliveryEvent);
        }
      }
    }

    // Return ACK to sender
    return {
      status: 'success',
      clientMessageId: data.clientMessageId,
      messageId: message.id,
    };
  }

  @SubscribeMessage('READ_MESSAGE')
  async handleReadMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { messageId: string; conversationId: string; senderId: string },
  ) {
    const readerId = socket.data.userId;
    
    const readAt = await this.messagingService.markMessageRead(data.messageId, readerId);

    // Notify original sender that this user read their message
    const senderSockets = this.connections[data.senderId];
    if (senderSockets && senderSockets.size > 0) {
      senderSockets.forEach((socketId) => {
        this.server.to(socketId).emit('MESSAGE_READ', {
          messageId: data.messageId,
          readBy: readerId,
          readAt: readAt.toISOString(),
        });
      });
    }
  }

  @SubscribeMessage('TYPING_START')
  async handleTypingStart(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { conversationId: string },
  ) {
    const userId = socket.data.userId;
    await this.broadcastToOthersInConversation(
      data.conversationId,
      userId,
      'USER_TYPING',
      { conversationId: data.conversationId, userId }
    );

    // Auto-timeout typing state after 4 seconds
    const timerKey = `${data.conversationId}:${userId}`;
    if (this.typingTimers.has(timerKey)) {
      clearTimeout(this.typingTimers.get(timerKey));
    }
    
    const timer = setTimeout(() => {
      this.handleTypingStop(socket, data);
      this.typingTimers.delete(timerKey);
    }, 4000);
    
    this.typingTimers.set(timerKey, timer);
  }

  @SubscribeMessage('TYPING_STOP')
  async handleTypingStop(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { conversationId: string },
  ) {
    const userId = socket.data.userId;
    
    const timerKey = `${data.conversationId}:${userId}`;
    if (this.typingTimers.has(timerKey)) {
      clearTimeout(this.typingTimers.get(timerKey));
      this.typingTimers.delete(timerKey);
    }

    await this.broadcastToOthersInConversation(
      data.conversationId,
      userId,
      'USER_TYPING_STOP',
      { conversationId: data.conversationId, userId }
    );
  }

  private async broadcastToOthersInConversation(
    conversationId: string, 
    senderId: string, 
    event: string, 
    payload: any
  ) {
    const participants = await this.messagingService.getConversationParticipants(conversationId);
    for (const p of participants) {
      if (p.userId !== senderId) {
        const targetSockets = this.connections[p.userId];
        if (targetSockets && targetSockets.size > 0) {
          targetSockets.forEach((socketId) => {
            this.server.to(socketId).emit(event, payload);
          });
        }
      }
    }
  }

  async broadcastNewMessage(conversationId: string, senderId: string, message: any) {
    const newMsgEvent = {
      event: 'NEW_MESSAGE',
      data: {
        messageId: message.id,
        conversationId,
        senderId,
        text: message.messageText,
        timestamp: message.createdAt.toISOString(),
      },
    };

    const participants = await this.messagingService.getConversationParticipants(conversationId);
    
    for (const p of participants) {
      if (p.userId !== senderId) {
        const targetSockets = this.connections[p.userId];
        if (targetSockets && targetSockets.size > 0) {
          targetSockets.forEach((socketId) => {
            this.server.to(socketId).emit('NEW_MESSAGE', newMsgEvent.data);
          });
          
          await this.messagingService.markMessageDelivered(message.id, p.userId);
        }
      }
    }
  }

  async broadcastMessageRead(conversationId: string, messageId: string, senderId: string, readerId: string, readAt: Date) {
    const senderSockets = this.connections[senderId];
    if (senderSockets && senderSockets.size > 0) {
      senderSockets.forEach((socketId) => {
        this.server.to(socketId).emit('MESSAGE_READ', {
          messageId,
          readBy: readerId,
          readAt: readAt.toISOString(),
        });
      });
    }
  }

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
