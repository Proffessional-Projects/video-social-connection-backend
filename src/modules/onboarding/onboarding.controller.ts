/* eslint-disable prettier/prettier */
import { Controller, Get, Post, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { OnboardingService } from './onboarding.service';
import { SaveNichesDto } from './dto/save-niches.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { ONBOARDING_ROUTES } from './constants/route';

@Controller('onboarding')
@ApiTags('Onboarding')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) { }

  @Get(ONBOARDING_ROUTES.NICHES)
  @ApiOperation({ summary: 'Get available content niches list' })
  async getAvailableNiches() {
    return this.onboardingService.getAvailableNiches();
  }

  @Post(ONBOARDING_ROUTES.COMPLETE)
  @ApiOperation({ summary: 'Save selected content niches' })
  async saveNiches(
    @GetUser('id') userId: string,
    @Body() saveNichesDto: SaveNichesDto,
  ) {
    return await this.onboardingService.saveNiches(
      userId,
      saveNichesDto.niches || [],
    );
  }

  @Get(ONBOARDING_ROUTES.SOCIAL_CONNECTIONS)
  @ApiOperation({ summary: 'Get social media connection status' })
  async getSocialConnectionStatus(@GetUser('id') userId: string) {
    return await this.onboardingService.getSocialConnectionStatus(userId);
  }
}
