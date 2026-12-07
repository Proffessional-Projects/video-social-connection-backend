import { IsEmail, IsOptional } from 'class-validator';

export class TestEmailDto {
  @IsEmail()
  @IsOptional()
  to?: string;
}
