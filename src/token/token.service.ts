import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';

@Injectable()
export class TokenService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async generateAccessToken(user: User): Promise<string> {
    const payload = { sub: user.id, email: user.email, roles: ['USER'] };
    return this.jwtService.sign(payload);
  }

  async generateRefreshToken(user: User, ipAddress?: string, deviceInfo?: string): Promise<string> {
    const plainToken = crypto.randomBytes(40).toString('hex');
    const salt = await bcrypt.genSalt();
    const tokenHash = await bcrypt.hash(plainToken, salt);
    
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30); // 30 days expiry

    const dbToken = await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
        ipAddress,
        deviceInfo,
      },
    });
    
    // Return token in format dbToken.id:plainToken
    return `${dbToken.id}:${plainToken}`;
  }

  async validateRefreshToken(tokenString: string) {
    const [id, plainToken] = tokenString.split(':');
    
    if (!id || !plainToken) {
      throw new UnauthorizedException('Invalid token format');
    }

    const refreshToken = await this.prisma.refreshToken.findUnique({ 
        where: { id },
        include: { user: true }
    });

    if (!refreshToken) {
      throw new UnauthorizedException('Token not found');
    }

    if (refreshToken.revoked) {
      throw new UnauthorizedException('Token revoked');
    }

    if (refreshToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Token expired');
    }

    const isMatch = await bcrypt.compare(plainToken, refreshToken.tokenHash);
    if (!isMatch) {
      throw new UnauthorizedException('Invalid token');
    }

    return refreshToken;
  }

  async revokeRefreshToken(id: string): Promise<void> {
    await this.prisma.refreshToken.update({
        where: { id },
        data: { 
            revoked: true,
            revokedAt: new Date()
        }
    });
  }
}
