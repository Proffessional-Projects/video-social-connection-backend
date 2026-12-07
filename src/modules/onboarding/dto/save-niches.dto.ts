import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsString, IsOptional } from 'class-validator';

export class SaveNichesDto {
  @ApiProperty({
    description: 'Array of content niches selected by the user (optional, can be empty)',
    example: ['Gaming', 'Tech & Gadgets', 'Education'],
    type: [String],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  niches?: string[];
}

