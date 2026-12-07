import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsArray, ArrayMinSize } from 'class-validator';

export class UploadVideoDto {
  @ApiProperty({
    description: 'Video caption/description',
    example: 'Check out this amazing content!',
  })
  @IsString()
  caption: string;

  @ApiProperty({
    description: 'Hashtags for the video',
    example: '#viral #trending #content',
  })
  @IsString()
  hashtags: string;

  @ApiProperty({
    description: 'Platform IDs to upload to',
    example: ['tiktok', 'instagram', 'youtube'],
    type: [String],
  })
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return value.split(',').map((s) => s.trim());
    return value;
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  platforms: string[];
}

