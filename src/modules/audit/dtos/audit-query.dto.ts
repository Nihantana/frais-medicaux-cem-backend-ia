import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class AuditQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['SUCCES', 'ECHEC', 'EN_COURS'])
  resultat?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  dateDebut?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  dateFin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  acteur?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  methode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  cible?: string;
}
