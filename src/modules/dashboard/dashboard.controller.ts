import { Controller, Get, UseGuards, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { DashboardService } from './dashboard.service';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError } from 'src/utils/serializer';

@Controller('dashboard')
@ApiTags('Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('kpis')
  @ApiOperation({ summary: 'Get dashboard KPI metrics' })
  async getKPIs(@GetUser('id') userId: string) {
    try {
      return await this.dashboardService.getKPIs(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('recent-videos')
  @ApiOperation({ summary: 'Get recently saved videos' })
  async getRecentVideos(@GetUser('id') userId: string) {
    try {
      return await this.dashboardService.getRecentVideos(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('recent-scripts')
  @ApiOperation({ summary: 'Get recently saved scripts' })
  async getRecentScripts(@GetUser('id') userId: string) {
    try {
      return await this.dashboardService.getRecentScripts(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}

