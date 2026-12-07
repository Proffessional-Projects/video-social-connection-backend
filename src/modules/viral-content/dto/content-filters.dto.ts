import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsEnum,
  IsArray,
  IsNumber,
  Min,
  Max,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { PaginationDto } from '../../pagination/dto/pagination.dto';

export enum Timeframe {
  DAILY = 'daily',
  WEEKLY = 'weekly',
}

export enum Platform {
  ALL = 'all',
  TIKTOK = 'tiktok',
  INSTAGRAM = 'instagram',
  YOUTUBE = 'youtube',
}

export class ContentFiltersDto extends PaginationDto {
  constructor() {
    super();
    // Set default limit to 20 instead of 10 for viral content
    this.limit = 20;
  }
  @ApiProperty({
    description: 'Content timeframe',
    enum: Timeframe,
    example: Timeframe.DAILY,
    required: false,
  })
  @IsOptional()
  @IsEnum(Timeframe)
  timeframe?: Timeframe;

  @ApiProperty({
    description: 'Social media platform',
    enum: Platform,
    example: Platform.ALL,
    required: false,
  })
  @IsOptional()
  @IsEnum(Platform)
  platform?: Platform;

  @ApiProperty({
    description: 'Search by title or hashtag',
    example: 'tech review',
    required: false,
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({
    description: 'Region filter',
    example: 'US',
    required: false,
  })
  @IsOptional()
  @IsString()
  region?: string;

  @ApiProperty({
    description: 'Duration filter in seconds (e.g., 1-10, 10-20, 20-30, 30+)',
    example: '10-20',
    required: false,
  })
  @IsOptional()
  @IsString()
  duration?: string;

  @ApiProperty({
    description: 'Minimum views for range filter (e.g., 100K, 1M, 5M)',
    example: '1M',
    required: false,
  })
  @IsOptional()
  @IsString()
  minViews?: string;

  @ApiProperty({
    description: 'Maximum views for range filter (e.g., 500K, 2M, 10M)',
    example: '5M',
    required: false,
  })
  @IsOptional()
  @IsString()
  maxViews?: string;

  @ApiProperty({
    description: 'Content niches to filter by',
    example: ['Gaming', 'Tech & Gadgets'],
    required: false,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      return value.split(',').map((v) => v.trim());
    }
    return value;
  })
  niches?: string[];

  // Virality filters
  @ApiProperty({
    description: 'Minimum virality score (0-1)',
    example: 0.3,
    required: false,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  minViralityScore?: number;

  @ApiProperty({
    description: 'Virality tier filter',
    enum: ['mega_viral', 'viral', 'trending', 'growing'],
    example: 'viral',
    required: false,
  })
  @IsOptional()
  @IsEnum(['mega_viral', 'viral', 'trending', 'growing'])
  viralityTier?: 'mega_viral' | 'viral' | 'trending' | 'growing';

  @ApiProperty({
    description: 'Minimum engagement rate (0-1)',
    example: 0.03,
    required: false,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  minEngagementRate?: number;

  @ApiProperty({
    description: 'Maximum age in hours',
    example: 72,
    required: false,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  maxAgeHours?: number;

  @ApiProperty({
    description: 'Exclude spam content',
    example: true,
    required: false,
    default: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  excludeSpam?: boolean = true;
}
