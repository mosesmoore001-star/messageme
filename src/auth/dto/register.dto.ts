import { IsEmail, IsNotEmpty, MinLength, Matches, IsOptional, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterDto {
  @ApiProperty({ example: 'john_doe', description: 'Username (3-30 chars, alphanumeric + underscore)' })
  @IsNotEmpty()
  @Matches(/^[a-zA-Z0-9_]{3,30}$/, {
    message: 'Username must be 3-30 chars, alphanumeric and underscores only',
  })
  username: string;

  @ApiPropertyOptional({ example: 'John Doe', description: 'Display name (max 100 chars)' })
  @IsOptional()
  @MaxLength(100)
  displayName?: string;

  @ApiProperty({ example: 'john@example.com', description: 'The email of the user' })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ example: 'StrongPassword123', description: 'The password of the user' })
  @IsNotEmpty()
  @MinLength(8)
  @Matches(/(?=.*[A-Z])(?=.*\d)/, { message: 'Password must contain at least one uppercase letter and one number' })
  password: string;
}
