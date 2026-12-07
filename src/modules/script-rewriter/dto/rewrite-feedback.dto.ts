import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class RewriteFeedbackDto {
  @ApiProperty({
    description: 'Human feedback for the next revision',
    example: 'Make it less dramatic and use shorter sentences.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  feedback: string;
}
