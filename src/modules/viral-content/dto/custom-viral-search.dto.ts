import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsArray,
  IsBoolean,
  IsNumber,
  MinLength,
  MaxLength,
  IsEnum,
  Min,
  Max,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { SocialPlatform } from '../viral-content-storage-v2.schema';

export class CustomViralSearchDto {
  @ApiProperty({
    description: 'Search keyword or topic (e.g., "Family Guy", "Taylor Swift")',
    example: 'Family Guy',
    minLength: 2,
    maxLength: 100,
  })
  @IsString()
  @MinLength(2, { message: 'Search query must be at least 2 characters' })
  @MaxLength(100, { message: 'Search query cannot exceed 100 characters' })
  @Transform(({ value }) => value?.trim())
  query: string;

  @ApiProperty({
    description: 'Platforms to search (default: all platforms)',
    enum: SocialPlatform,
    isArray: true,
    required: false,
    example: ['tiktok', 'youtube'],
  })
  @IsOptional()
  @IsArray()
  @IsEnum(SocialPlatform, { each: true })
  platforms?: SocialPlatform[];

  @ApiProperty({
    description: 'Force fresh fetch, ignoring cache (uses rate limit)',
    required: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  forceRefresh?: boolean;

  @ApiProperty({
    description: 'Page number for pagination (starts from 1)',
    required: false,
    default: 1,
    minimum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10) || 1)
  page?: number;

  @ApiProperty({
    description: 'Number of items per page (default 20, max 100)',
    required: false,
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Transform(({ value }) => Math.min(parseInt(value, 10) || 20, 100))
  limit?: number;
}

export class CustomSearchRateLimitResponse {
  @ApiProperty({ description: 'Whether the search is allowed' })
  allowed: boolean;

  @ApiProperty({
    description: 'Time when rate limit resets (if exceeded)',
    required: false,
  })
  retryAfter?: Date;

  @ApiProperty({ description: 'Daily search limit for user tier' })
  dailyLimit: number;

  @ApiProperty({ description: 'Searches used today' })
  used: number;

  @ApiProperty({ description: 'Remaining searches today' })
  remaining: number;
}

export class CustomSearchResultDto {
  @ApiProperty({ description: 'List of viral videos matching the search' })
  videos: any[];

  @ApiProperty({ description: 'Whether results came from cache' })
  fromCache: boolean;

  @ApiProperty({ description: 'When the results were fetched/cached' })
  fetchedAt: Date;

  @ApiProperty({ description: 'Normalized search query' })
  query: string;

  @ApiProperty({ description: 'Platforms that were searched' })
  platforms: string[];

  @ApiProperty({ description: 'Pagination information', required: false })
  pagination?: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };

  @ApiProperty({
    description: 'Rate limit information',
    required: false,
  })
  rateLimit?: {
    dailyLimit: number;
    used: number;
    remaining: number;
  };
}
