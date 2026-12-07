import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsString, IsUrl, MinLength, MaxLength, IsOptional, IsInt, Min, Max } from 'class-validator';

export class RewriteScriptDto {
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
    description: 'Number of channel videos to use for transcript/style analysis',
    example: 20,
    required: false,
    default: 20,
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  n?: number;
}
