import {
  Controller,
  Get,
  Put,
  Post,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
  ParseUUIDPipe,
  BadRequestException,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiParam,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePrivacyDto } from './dto/update-privacy.dto';
import { ProfilePictureUrlDto } from './dto/profile-picture-url.dto';
import { StorageService } from '../storage/storage.service';

@ApiTags('users')
@Controller('api/v1')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly storageService: StorageService,
  ) {}

  // ─── GET /api/v1/users/profile ───────────────────────────────────────────────

  @Get('users/profile')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current user profile' })
  async getMyProfile(@Request() req: any) {
    const user = await this.usersService.findById(req.user.userId);
    return this.usersService.getPublicProfile(user, req.user.userId);
  }

  // ─── GET /api/v1/users/:userId ───────────────────────────────────────────────

  @Get('users/:userId')
  @ApiOperation({ summary: 'Get a public user profile' })
  @ApiParam({ name: 'userId', description: 'Target user UUID' })
  @ApiResponse({ status: 200, description: 'User profile returned.' })
  @ApiResponse({ status: 404, description: 'User not found.' })
  async getProfile(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Request() req: any,
  ) {
    const target = await this.usersService.findById(userId);
    const viewerId: string | null = req.user?.userId ?? null;
    return this.usersService.getPublicProfile(target, viewerId);
  }

  // ─── PUT /api/v1/users/me ────────────────────────────────────────────────────

  @Put('users/me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update current user profile' })
  @ApiResponse({ status: 200, description: 'Profile updated.' })
  async updateProfile(@Request() req: any, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(req.user.userId, dto);
  }

  // ─── PUT /api/v1/users/me/privacy ────────────────────────────────────────────

  @Put('users/me/privacy')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update privacy settings (presence visibility)' })
  @ApiResponse({ status: 200, description: 'Privacy settings updated.' })
  async updatePrivacy(@Request() req: any, @Body() dto: UpdatePrivacyDto) {
    return this.usersService.updatePrivacy(req.user.userId, dto);
  }

  // ─── POST /api/v1/users/me/profile-picture ───────────────────────────────────
  // In a real system the client uploads directly to S3 via a signed URL and then
  // POSTs the resulting CDN URL here.  For now we accept the URL in the body.

  @Post('users/me/profile-picture')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiOperation({ summary: 'Upload profile picture to Cloudflare R2' })
  @ApiResponse({ status: 200, description: 'Profile picture updated.' })
  async updateProfilePicture(
    @Request() req: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    const fileExtension = file.originalname.split('.').pop();
    const fileName = `profiles/${req.user.userId}-${Date.now()}.${fileExtension}`;
    
    // Upload to R2 — returns a permanent public URL
    const publicUrl = await this.storageService.uploadFile(file.buffer, fileName, file.mimetype);

    return this.usersService.updateProfilePicture(
      req.user.userId,
      publicUrl,
    );
  }

  // ─── GET /api/v1/users/search ────────────────────────────────────────────────

  @Get('users/search')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Search users by username or display name' })
  @ApiQuery({ name: 'q', description: 'Search query (min 2 chars)' })
  @ApiQuery({ name: 'limit', required: false, description: 'Max results (default 20)' })
  @ApiQuery({ name: 'cursor', required: false, description: 'Pagination cursor' })
  @ApiResponse({ status: 200, description: 'Search results returned.' })
  async searchUsers(
    @Query('q') query: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    if (!query || query.trim().length < 2) {
      throw new BadRequestException('Query must be at least 2 characters');
    }
    return this.usersService.searchUsers(
      query.trim(),
      limit ? parseInt(limit, 10) : 20,
      cursor,
    );
  }

  // ─── GET /api/v1/presence/:userId ────────────────────────────────────────────

  @Get('presence/:userId')
  @ApiOperation({ summary: 'Get presence (online/offline) for a user' })
  @ApiParam({ name: 'userId', description: 'Target user UUID' })
  @ApiResponse({ status: 200, description: 'Presence info returned.' })
  async getPresence(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Request() req: any,
  ) {
    const viewerId: string | null = req.user?.userId ?? null;
    return this.usersService.getPresence(userId, viewerId);
  }
}
