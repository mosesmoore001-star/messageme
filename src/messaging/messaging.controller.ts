import { Controller, Post, Get, Patch, Body, Param, Query, UseGuards, Request, ParseUUIDPipe } from '@nestjs/common';
import { MessagingService } from './messaging.service';
import { MessagingGateway } from './messaging.gateway';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';

@ApiTags('messaging')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('api/v1')
export class MessagingController {
  constructor(
    private readonly messagingService: MessagingService,
    private readonly messagingGateway: MessagingGateway,
  ) {}

  // ─── CHATS ───────────────────────────────────────────────────────────────────

  @Post('chats')
  @ApiOperation({ summary: 'Create or get a 1-on-1 conversation' })
  async createConversation(@Request() req, @Body() dto: CreateConversationDto) {
    return this.messagingService.createConversation(req.user.userId, dto.participantId);
  }

  @Get('chats')
  @ApiOperation({ summary: 'Get list of conversations for current user' })
  async getUserChats(@Request() req) {
    return this.messagingService.getUserConversations(req.user.userId);
  }

  @Get('chats/:id/messages')
  @ApiOperation({ summary: 'Get message history for a conversation' })
  async getMessages(
    @Request() req,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    const parsedLimit = limit ? parseInt(limit, 10) : 50;
    return this.messagingService.getMessages(conversationId, req.user.userId, parsedLimit, cursor);
  }

  // ─── MESSAGES ────────────────────────────────────────────────────────────────

  @Post('messages')
  @ApiOperation({ summary: 'Send a message' })
  async sendMessage(
    @Request() req,
    @Body() dto: { conversationId: string; text: string },
  ) {
    const senderId = req.user.userId;
    const message = await this.messagingService.saveMessage(
      dto.conversationId,
      senderId,
      dto.text,
    );

    // Broadcast via Gateway
    await this.messagingGateway.broadcastNewMessage(dto.conversationId, senderId, message);

    return message;
  }

  @Patch('messages/:id/read')
  @ApiOperation({ summary: 'Mark a message as read' })
  async markRead(
    @Request() req,
    @Param('id', ParseUUIDPipe) messageId: string,
  ) {
    const readerId = req.user.userId;

    // Fetch message to know sender
    const message = await this.messagingService.getMessageById(messageId);
    if (!message) {
      return { success: false, reason: 'Message not found' };
    }

    const readAt = await this.messagingService.markMessageRead(messageId, readerId);

    // Broadcast via Gateway
    await this.messagingGateway.broadcastMessageRead(
      message.conversationId,
      messageId,
      message.senderId,
      readerId,
      readAt
    );

    return { success: true, readAt };
  }
}
