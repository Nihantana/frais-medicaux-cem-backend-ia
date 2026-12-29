import { IsDateString, IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';

export const STATUTS_STATISTIQUES = ['EN_ATTENTE', 'VALIDEE', 'REFUSEE'] as const;
export type StatutStatistique = (typeof STATUTS_STATISTIQUES)[number];

export class AttestationStatisticsQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsIn(STATUTS_STATISTIQUES) statut?: StatutStatistique;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) creeParId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) decisionParId?: number;
  @IsOptional() @IsString() naturePrestation?: string;
  @IsOptional() @IsString() servicePrestataire?: string;
}
