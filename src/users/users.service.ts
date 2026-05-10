import {
  Injectable,
  ConflictException,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from '../prisma/prisma.service';
import { SearchService } from '../search/search.service';
import { RegisterDto } from '../auth/dto/register.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePrivacyDto } from './dto/update-privacy.dto';
import { User, PresenceVisibility, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private searchService: SearchService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  // ─── Auth helpers ────────────────────────────────────────────────────────────

  async createUser(registerDto: RegisterDto): Promise<User> {
    const { username, email, password, displayName } = registerDto;

    const existingUser = await this.prisma.user.findFirst({
      where: { OR: [{ email }, { username }] },
    });
    if (existingUser) {
      throw new ConflictException('Username or email already exists');
    }

    const salt = await bcrypt.genSalt();
    const passwordHash = await bcrypt.hash(password, salt);

    const user = await this.prisma.user.create({
      data: {
        username,
        displayName: displayName ?? username,
        email,
        passwordHash,
      },
    });

    // Sync to Meilisearch
    await this.searchService.indexUser(user);
    
    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findById(id: string): Promise<User> {
    const cacheKey = `user:profile:${id}`;
    const cachedUser = await this.cacheManager.get<User>(cacheKey);
    if (cachedUser) return cachedUser;

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    
    // Cache for 15 minutes (900000 ms)
    await this.cacheManager.set(cacheKey, user, 900000);
    return user;
  }

  private async invalidateProfileCache(userId: string) {
    await this.cacheManager.del(`user:profile:${userId}`);
  }

  // ─── Profile ─────────────────────────────────────────────────────────────────

  getPublicProfile(
    target: User,
    viewerId: string | null,
  ): {
    id: string;
    username: string;
    displayName: string;
    bio: string | null;
    profilePictureUrl: string | null;
    isOnline: boolean | null;
    lastSeenAt: Date | null;
  } {
    const isSelf = viewerId === target.id;
    const canSeePresence =
      isSelf ||
      target.presenceVisibility === PresenceVisibility.everyone;

    return {
      id: target.id,
      username: target.username,
      displayName: target.displayName,
      bio: target.bio,
      profilePictureUrl: target.profilePictureUrl,
      isOnline: canSeePresence ? target.isOnline : null,
      lastSeenAt: canSeePresence ? target.lastSeenAt : null,
    };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<User> {
    const user = await this.findById(userId);

    if (dto.username && dto.username !== user.username) {
      const taken = await this.prisma.user.findFirst({
        where: { username: dto.username, id: { not: userId } },
      });
      if (taken) {
        throw new ConflictException('Username already taken');
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        username: dto.username,
        displayName: dto.displayName,
        bio: dto.bio,
      },
    });
    
    await this.invalidateProfileCache(userId);
    await this.searchService.indexUser(updated);

    return updated;
  }

  async updatePrivacy(userId: string, dto: UpdatePrivacyDto): Promise<User> {
    await this.findById(userId); // Ensure user exists
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        presenceVisibility: dto.presenceVisibility as PresenceVisibility,
      },
    });
    await this.invalidateProfileCache(userId);
    return updated;
  }

  async updateProfilePicture(userId: string, url: string): Promise<User> {
    await this.findById(userId); // Ensure user exists
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { profilePictureUrl: url },
    });
    await this.invalidateProfileCache(userId);
    await this.searchService.indexUser(updated);

    return updated;
  }

  // ─── Search ──────────────────────────────────────────────────────────────────

  async searchUsers(
    query: string,
    limit = 20,
    cursor?: string,
  ): Promise<{ users: Partial<User>[]; nextCursor: string | null }> {
    const offset = cursor ? parseInt(Buffer.from(cursor, 'base64').toString(), 10) : 0;

    // Use Meilisearch instead of Postgres
    const meiliResults = await this.searchService.searchUsers(query, limit, offset);
    
    let nextCursor: string | null = null;
    if (offset + limit < meiliResults.estimatedTotalHits) {
      nextCursor = Buffer.from(String(offset + limit)).toString('base64');
    }

    return { users: meiliResults.hits as Partial<User>[], nextCursor };
  }

  // ─── Presence ────────────────────────────────────────────────────────────────

  async setOnline(userId: string): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { isOnline: true },
    });
    await this.cacheManager.set(`presence:user:${userId}`, 'ONLINE', 0);
    await this.invalidateProfileCache(userId);
    await this.searchService.indexUser(updated);
  }

  async setOffline(userId: string): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        isOnline: false,
        lastSeenAt: new Date(),
      },
    });
    await this.cacheManager.set(`presence:user:${userId}`, 'OFFLINE', 0);
    await this.invalidateProfileCache(userId);
    await this.searchService.indexUser(updated);
  }

  async getPresence(
    targetId: string,
    viewerId: string | null,
  ): Promise<{ userId: string; isOnline: boolean | null; lastSeenAt: Date | null }> {
    const target = await this.findById(targetId);

    const isSelf = viewerId === targetId;
    const canSee =
      isSelf || target.presenceVisibility === PresenceVisibility.everyone;

    if (!canSee) {
      return { userId: target.id, isOnline: null, lastSeenAt: null };
    }

    const cachedStatus = await this.cacheManager.get<string>(`presence:user:${targetId}`);
    
    return {
      userId: target.id,
      isOnline: cachedStatus ? cachedStatus === 'ONLINE' : target.isOnline,
      lastSeenAt: target.lastSeenAt,
    };
  }
}
