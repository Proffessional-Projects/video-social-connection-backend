import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class StartRewriteSessionDto {
  @ApiProperty({
    description: 'Original script to rewrite',
    example: 'Your original video script here...',
  })
  @IsString()
  @MinLength(50)
  @MaxLength(5000)
  script: string;

  @ApiProperty({
    description: 'Reference YouTube channel URL',
    example: 'https://www.youtube.com/@channelname',
  })
  @IsString()
  @IsUrl()
  referenceChannelUrl: string;

  @ApiProperty({
    description: 'Number of channel videos to use for style analysis in HITL mode',
    example: 10,
    required: false,
    default: 10,
    minimum: 1,
    maximum: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  n?: number;

  @ApiPropertyOptional({
    description: 'Optional user-provided guidance for rewriting (maximum 4 lines)',
    example: 'Keep the hook less aggressive.\nAvoid fear-heavy words.\nUse shorter sentences.',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @Matches(/^(?:[^\r\n]*)(?:\r?\n[^\r\n]*){0,3}$/, {
    message: 'custom_instructions must contain at most 4 lines.',
  })
  custom_instructions?: string;
}
