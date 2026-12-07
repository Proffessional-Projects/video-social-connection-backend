import {
  IsString,
  IsOptional,
  IsArray,
  IsNumber,
  Min,
  Max,
  MinLength,
  MaxLength,
  IsEnum,
  IsBoolean,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { SocialPlatform } from '../viral-content-storage-v2.schema';

export class SemanticSearchDto {
  @ApiProperty({
    description:
      'Natural language search query. AI will expand this with related terms for better results. ' +
      'Examples: "fitness motivation workout", "cooking healthy recipes", "business tips entrepreneurship"',
    example: 'motivational fitness transformation',
    minLength: 2,
    maxLength: 200,
  })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  query: string;

  @ApiPropertyOptional({
    description:
      'Filter results by specific platforms. If not provided, searches all platforms.',
    enum: SocialPlatform,
    isArray: true,
    example: ['youtube', 'tiktok'],
  })
  @IsOptional()
  @IsArray()
  @IsEnum(SocialPlatform, { each: true })
  platforms?: SocialPlatform[];

  @ApiPropertyOptional({
    description:
      'Filter by content niches. Must match exactly as stored (e.g., "Fitness & Health", "Lifestyle", "Education"). ' +
      'If not provided, searches all niches.',
    example: ['Fitness & Health', 'Lifestyle'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  niches?: string[];

  @ApiPropertyOptional({
    description: 'Maximum number of results to return per page (1-100)',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    description: 'Page number for pagination (starts from 1)',
    default: 1,
    minimum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description:
      'Exclude content flagged as likely spam (hashtag stuffing, niche mismatch, etc.)',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  excludeSpam?: boolean = true;
}
