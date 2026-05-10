import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class RefreshDto {
  @ApiProperty({ example: 'refresh-token-string', description: 'The refresh token' })
  @IsNotEmpty()
  @IsString()
  refreshToken: string;
}
