import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUrl, Max, Min } from 'class-validator';

export class VideoTranscriptDto {
  @ApiProperty({
    description: 'YouTube video URL',
    example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  })
  @IsString()
  @IsUrl()
  videoUrl: string;
}

export class ChannelTranscriptsDto {
  @ApiProperty({
    description: 'Reference YouTube channel URL',
    example: 'https://www.youtube.com/@channelname',
  })
  @IsString()
  @IsUrl()
  channelUrl: string;

  @ApiProperty({
    description: 'Number of top videos to fetch transcripts for',
    example: 10,
    required: false,
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  n?: number;
}
