import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from '../prisma/prisma.service';

// ─── TTL Constants (ms) ───────────────────────────────────────────────────────
const TTL = {
  PARTICIPANTS: 5 * 60 * 1000,       // 5 min  — changes rarely
  CONVERSATIONS_LIST: 60 * 1000,     // 1 min  — updated on new messages
};

@Injectable()
export class MessagingService {
  constructor(
    private prisma: PrismaService,
    @Inject(CACHE_MANAGER) private cache: Cache,
  ) {}

  // ─── Cache helpers ─────────────────────────────────────────────────────────

  private async invalidateConversationsList(userId: string) {
    await this.cache.del(`conversations:${userId}`);
  }

  // ─── Conversations ─────────────────────────────────────────────────────────

  async createConversation(userId: string, participantId: string) {
    if (userId === participantId) {
      throw new ForbiddenException('Cannot create a conversation with yourself');
    }

    const existing = await this.prisma.conversation.findFirst({
      where: {
        AND: [
          { participants: { some: { userId } } },
          { participants: { some: { userId: participantId } } },
        ]
      }
    });

    if (existing) {
      return { conversationId: existing.id };
    }

    const participant = await this.prisma.user.findUnique({ where: { id: participantId } });
    if (!participant) {
      throw new NotFoundException('Participant not found');
    }

    const conversation = await this.prisma.conversation.create({
      data: {
        participants: {
          create: [{ userId }, { userId: participantId }]
        }
      }
    });

    // Invalidate both users' conversation list caches
    await Promise.all([
      this.invalidateConversationsList(userId),
      this.invalidateConversationsList(participantId),
    ]);

    return { conversationId: conversation.id };
  }

  // Cache-Aside: user conversation list (invalidated on new messages)
  async getUserConversations(userId: string) {
    const cacheKey = `conversations:${userId}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return cached;

    const conversations = await this.prisma.conversation.findMany({
      where: { participants: { some: { userId } } },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
                profilePictureUrl: true,
                isOnline: true,
                lastSeenAt: true,
              }
            }
          }
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Stagger TTL slightly to avoid cache avalanche
    const ttl = TTL.CONVERSATIONS_LIST + Math.floor(Math.random() * 10000);
    await this.cache.set(cacheKey, conversations, ttl);

    return conversations;
  }

  // ─── Messages ──────────────────────────────────────────────────────────────

  async getMessages(conversationId: string, userId: string, limit = 50, cursor?: string) {
    // Verify membership (Cache-Aside for participants)
    const participants = await this.getConversationParticipants(conversationId);
    const isMember = participants.some(p => p.userId === userId);
    if (!isMember) {
      throw new ForbiddenException('You are not part of this conversation');
    }

    // Message history is NOT cached — always fresh from DB for consistency
    const messages = await this.prisma.message.findMany({
      where: { conversationId },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { createdAt: 'desc' },
      include: { receipts: true }
    });

    let nextCursor: string | null = null;
    if (messages.length > limit) {
      const nextItem = messages.pop();
      nextCursor = nextItem?.id ?? null;
    }

    return { messages, nextCursor };
  }

  async saveMessage(conversationId: string, senderId: string, text: string) {
    const message = await this.prisma.message.create({
      data: {
        conversationId,
        senderId,
        messageText: text,
        status: 'SENT',
      }
    });

    const otherParticipants = await this.prisma.conversationParticipant.findMany({
      where: { conversationId, userId: { not: senderId } }
    });

    if (otherParticipants.length > 0) {
      await this.prisma.messageReceipt.createMany({
        data: otherParticipants.map(p => ({
          messageId: message.id,
          userId: p.userId,
        }))
      });
    }

    // Invalidate conversation list cache for ALL participants (write-through pattern)
    const allParticipants = [{ userId: senderId }, ...otherParticipants];
    await Promise.all(
      allParticipants.map(p => this.invalidateConversationsList(p.userId))
    );

    return message;
  }

  async markMessageDelivered(messageId: string, userId: string) {
    await this.prisma.messageReceipt.update({
      where: { messageId_userId: { messageId, userId } },
      data: { deliveredAt: new Date() }
    });

    await this.prisma.message.update({
      where: { id: messageId },
      data: { status: 'DELIVERED' }
    });
  }

  async markMessageRead(messageId: string, userId: string) {
    const now = new Date();
    await this.prisma.messageReceipt.update({
      where: { messageId_userId: { messageId, userId } },
      data: { readAt: now, deliveredAt: now }
    });

    await this.prisma.message.update({
      where: { id: messageId },
      data: { status: 'READ' }
    });

    return now;
  }

  async getMessageById(messageId: string) {
    return this.prisma.message.findUnique({
      where: { id: messageId },
      include: { receipts: true }
    });
  }

  // ─── Participants (Cache-Aside, used heavily by gateway) ───────────────────

  async getConversationParticipants(conversationId: string) {
    const cacheKey = `participants:${conversationId}`;
    const cached = await this.cache.get<{ userId: string }[]>(cacheKey);
    if (cached) return cached;

    const participants = await this.prisma.conversationParticipant.findMany({
      where: { conversationId },
      select: { userId: true }
    });

    await this.cache.set(cacheKey, participants, TTL.PARTICIPANTS);
    return participants;
  }
}
