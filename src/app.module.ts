import { Module } from '@nestjs/common';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { TokenModule } from './token/token.module';
import { PresenceModule } from './presence/presence.module';
import { PrismaModule } from './prisma/prisma.module';
import { MessagingModule } from './messaging/messaging.module';
import { StorageModule } from './storage/storage.module';
import { SearchModule } from './search/search.module';

import { CacheModule } from '@nestjs/cache-manager';
import { redisStore } from 'cache-manager-redis-yet';

/**
 * Resolve Redis connection URL from environment variables.
 * Supports both a single REDIS_URL and Railway-injected REDISHOST + REDISPORT.
 */
function getRedisUrl(): string | null {
  if (process.env.REDIS_URL) return process.env.REDIS_URL;

  // Railway injects REDISHOST, REDISPORT, REDISPASSWORD separately
  const host = process.env.REDISHOST;
  const port = process.env.REDISPORT || '6379';
  const password = process.env.REDISPASSWORD;

  if (host) {
    return password
      ? `redis://:${password}@${host}:${port}`
      : `redis://${host}:${port}`;
  }

  return null;
}

@Module({
  imports: [
    CacheModule.registerAsync({
      isGlobal: true,
      useFactory: async () => {
        const redisUrl = getRedisUrl();
        if (redisUrl) {
          return {
            store: await redisStore({ url: redisUrl }),
            ttl: 900000,
          };
        }
        // Fallback to in-memory cache for local dev
        return { ttl: 900000 };
      },
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    TokenModule,
    PresenceModule,
    MessagingModule,
    StorageModule,
    SearchModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
