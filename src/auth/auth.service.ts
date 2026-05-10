import { Injectable, UnauthorizedException } from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { TokenService } from '../token/token.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import * as bcrypt from 'bcrypt';

@Injectable()
export class AuthService {
  constructor(
    private usersService: UsersService,
    private tokenService: TokenService,
  ) {}

  async registerUser(registerDto: RegisterDto) {
    const user = await this.usersService.createUser(registerDto);
    return {
      userId: user.id,
      message: 'User registered successfully',
    };
  }

  async loginUser(loginDto: LoginDto, ipAddress?: string, deviceInfo?: string) {
    const user = await this.usersService.findByEmail(loginDto.email);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isMatch = await bcrypt.compare(loginDto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const accessToken = await this.tokenService.generateAccessToken(user);
    const refreshToken = await this.tokenService.generateRefreshToken(user, ipAddress, deviceInfo);

    return {
      accessToken,
      refreshToken,
      expiresIn: 900,
    };
  }

  async refreshAccessToken(refreshTokenString: string, ipAddress?: string, deviceInfo?: string) {
    const validToken = await this.tokenService.validateRefreshToken(refreshTokenString);
    
    // Revoke old token
    await this.tokenService.revokeRefreshToken(validToken.id);

    // Generate new tokens
    const accessToken = await this.tokenService.generateAccessToken(validToken.user);
    const newRefreshToken = await this.tokenService.generateRefreshToken(validToken.user, ipAddress, deviceInfo);

    return {
      accessToken,
      refreshToken: newRefreshToken,
      expiresIn: 900,
    };
  }

  async logoutUser(refreshTokenString: string) {
    try {
      const validToken = await this.tokenService.validateRefreshToken(refreshTokenString);
      await this.tokenService.revokeRefreshToken(validToken.id);
    } catch (e) {
      // Ignore if token is already invalid/expired
    }

    return {
      message: 'Logged out successfully',
    };
  }
}
