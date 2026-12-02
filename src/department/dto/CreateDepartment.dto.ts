// src/departments/dto/department.dto.ts
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateDepartmentDto {
  @IsNotEmpty()
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  code?: string;

  @IsOptional()
  @IsIn(['intermediate', 'bs_adp'])
  category?: 'intermediate' | 'bs_adp' | null;
}
