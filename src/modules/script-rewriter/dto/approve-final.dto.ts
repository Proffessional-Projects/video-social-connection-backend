import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ApproveFinalRewriteDto {
  @ApiProperty({
    description: 'Whether to save approved rewrite to library',
    required: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  saveToLibrary?: boolean;

  @ApiProperty({
    description: 'Optional title when saving approved rewrite',
    required: false,
    example: 'Rewritten script v1',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;
}
