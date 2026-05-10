import { ApiProperty } from '@nestjs/swagger';

export class ProfilePictureUrlDto {
  @ApiProperty({ description: 'Final CDN URL of the uploaded profile picture' })
  profilePictureUrl: string;
}
