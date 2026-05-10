import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class MessagingService {
  constructor(private prisma: PrismaService) {}

  async createConversation(userId: string, participantId: string) {
    if (userId === participantId) {
      throw new ForbiddenException('Cannot create a conversation with yourself');
    }

    // Check if conversation already exists between these two users
    const existing = await this.prisma.conversation.findFirst({
      where: {
        AND: [
          { participants: { some: { userId: userId } } },
          { participants: { some: { userId: participantId } } }
        ]
      }
    });

    if (existing) {
      return { conversationId: existing.id };
    }

    // Verify participant exists
    const participant = await this.prisma.user.findUnique({ where: { id: participantId } });
    if (!participant) {
      throw new NotFoundException('Participant not found');
    }

    const conversation = await this.prisma.conversation.create({
      data: {
        participants: {
          create: [
            { userId },
            { userId: participantId }
          ]
        }
      }
    });

    return { conversationId: conversation.id };
  }

  async getMessages(conversationId: string, userId: string, limit: number = 50, cursor?: string) {
    // Verify user is part of the conversation
    const participant = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId } }
    });

    if (!participant) {
      throw new ForbiddenException('You are not part of this conversation');
    }

    const messages = await this.prisma.message.findMany({
      where: { conversationId },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { createdAt: 'desc' },
      include: {
        receipts: true
      }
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
    
    // Also create initial receipts for other participants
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
      data: {
        readAt: now,
        // If not delivered yet, mark delivered too
        deliveredAt: now, 
      }
    });

    await this.prisma.message.update({
      where: { id: messageId },
      data: { status: 'READ' }
    });
    
    return now;
  }

  async getConversationParticipants(conversationId: string) {
    return this.prisma.conversationParticipant.findMany({
      where: { conversationId },
      select: { userId: true }
    });
  }

  async getUserConversations(userId: string) {
    return this.prisma.conversation.findMany({
      where: {
        participants: {
          some: { userId }
        }
      },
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
      orderBy: {
        createdAt: 'desc'
      }
    });
  }

  async getMessageById(messageId: string) {
    return this.prisma.message.findUnique({
      where: { id: messageId },
      include: {
        receipts: true,
      }
    });
  }
}
