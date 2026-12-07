import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsDateString } from 'class-validator';
import { FindCompetitorsDto } from './find-competitors.dto';

export class AnalyzeChannelDto extends FindCompetitorsDto {

  @ApiPropertyOptional({
    description: 'Start date for analytics (YYYY-MM-DD)',
    example: '2025-01-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'End date for analytics (YYYY-MM-DD)',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

