import { IsEnum, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PresenceVisibility } from '@prisma/client';

export class UpdatePrivacyDto {
  @ApiPropertyOptional({
    enum: PresenceVisibility,
    description: 'Who can see your presence/last seen',
  })
  @IsOptional()
  @IsEnum(PresenceVisibility)
  presenceVisibility?: PresenceVisibility;
}
