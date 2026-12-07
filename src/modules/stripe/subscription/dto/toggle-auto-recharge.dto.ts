import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class ToggleAutoRechargeDto {
  @ApiProperty({
    description:
      'Enable or disable auto-recharge at period end. true = subscription renews automatically, false = subscription cancels at period end.',
    example: true,
  })
  @IsBoolean()
  autoRecharge: boolean;
}
