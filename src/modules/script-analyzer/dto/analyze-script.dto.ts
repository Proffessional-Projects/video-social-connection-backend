import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  MinLength,
  MaxLength,
  IsOptional,
  IsBoolean,
  IsNumber,
} from 'class-validator';

export class AnalyzeScriptDto {
  @ApiProperty({
    description: 'Video script to analyze',
    example:
      'Are you making these mistakes with your morning routine? I used to wake up tired every single day until I discovered this simple 5-minute hack...',
  })
  @IsString()
  @MinLength(50)
  @MaxLength(5000)
  script: string;

  @ApiProperty({
    description: 'Whether to save the script to library',
    required: false,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  saveToLibrary?: boolean;
}

export class SaveScriptDto {
  @ApiProperty({
    description: 'Title for the saved script',
    example: 'Morning Routine Hook',
  })
  @IsString()
  title: string;

  @ApiProperty({
    description: 'Script content',
  })
  @IsString()
  content: string;

  @ApiProperty({ description: 'Summary of the script' })
  @IsString()
  @IsOptional()
  summary?: string;

  @ApiProperty({ description: 'Engagement score (0-10)' })
  @IsNumber()
  @IsOptional()
  engagementScore?: number;

  @ApiProperty({ description: 'Audience targeting description' })
  @IsString()
  @IsOptional()
  audienceTargeting?: string;

  @ApiProperty({ description: 'Detailed hook analysis' })
  @IsOptional()
  hookAnalysis?: any;

  @ApiProperty({ description: 'Structure breakdown' })
  @IsOptional()
  structureBreakdown?: any;

  @ApiProperty({ description: 'CTA analysis' })
  @IsString()
  @IsOptional()
  ctaAnalysis?: string;

  @ApiProperty({ description: 'Tone analysis' })
  @IsString()
  @IsOptional()
  toneAnalysis?: string;

  // Keeping existing fields as they might be used elsewhere or overlapping
  @ApiProperty({ description: 'Hook quality score', example: 8 })
  @IsOptional()
  hookQuality?: number;

  @ApiProperty({ description: 'Pacing score', example: 7 })
  @IsOptional()
  pacing?: number;

  @ApiProperty({ description: 'Tone score', example: 9 })
  @IsOptional()
  tone?: number;

  @ApiProperty({ description: 'Call to action strength', example: 'Strong' })
  @IsOptional()
  callToAction?: string;

  @ApiProperty({ description: 'Script strengths', type: [String] })
  @IsOptional()
  strengths?: string[];

  @ApiProperty({ description: 'Retention issues', type: [String] })
  @IsOptional()
  retentionIssues?: string[];

  @ApiProperty({ description: 'Improvement suggestions', type: [String] })
  @IsOptional()
  improvementSuggestions?: string[];
}

