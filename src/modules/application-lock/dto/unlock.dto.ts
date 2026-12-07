import { IsString, IsNotEmpty } from 'class-validator';

export class UnlockDto {
  @IsString()
  @IsNotEmpty()
  password: string;
}
