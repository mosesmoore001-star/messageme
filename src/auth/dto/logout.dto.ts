import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class LogoutDto {
  @ApiProperty({ example: 'refresh-token-string', description: 'The refresh token to revoke' })
  @IsNotEmpty()
  @IsString()
  refreshToken: string;
}
