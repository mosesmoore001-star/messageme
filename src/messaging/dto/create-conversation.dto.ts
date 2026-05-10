import { IsUUID, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateConversationDto {
  @ApiProperty({ description: 'The user ID of the participant to chat with' })
  @IsUUID()
  @IsNotEmpty()
  participantId: string;
}
