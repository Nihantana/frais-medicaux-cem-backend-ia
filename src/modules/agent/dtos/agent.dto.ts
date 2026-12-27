import {
  IsDate,
  IsEnum,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { Type, Expose } from 'class-transformer';
import { PartialType, OmitType } from '@nestjs/mapped-types';
import { Sexe } from '../../personne/personne.types.js';
import { BackOfficeFrontOffice } from '../types/agent.enum.types.js';
import { StatutPEC } from '../types/agent.types.js';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AgentInputDto {
  @IsNotEmpty()
  @Type(() => Number)
  @IsInt()
  matricule!: number;

  @IsString()
  @IsNotEmpty()
  nom!: string;

  @IsString()
  @IsNotEmpty()
  prenom!: string;

  @IsEnum(StatutPEC)
  statutPEC!: StatutPEC;

  @Type(() => Date)
  @IsDate()
  dateNaissance!: Date;

  @IsEnum(Sexe)
  sexe!: Sexe;

  @IsOptional()
  @IsEmail()
  @ApiPropertyOptional({ type: String, format: 'email', nullable: true })
  email?: string | null;

  @IsEnum(BackOfficeFrontOffice)
  backOfficeFrontOffice!: BackOfficeFrontOffice;

  @IsOptional()
  @IsString()
  observationMatricule?: string | null;

  @Type(() => Date)
  @IsDate()
  dateEntree!: Date;

  @IsOptional()
  @IsString()
  fonction?: string | null;

  @IsOptional()
  @IsString()
  categorieID?: string | null;

  @IsOptional()
  @IsString()
  structureID?: string | null;

  @IsOptional()
  @IsString()
  codeService?: string | null;
}

export class AgentUpdateDto extends PartialType(
  OmitType(AgentInputDto, ['matricule'] as const),
) {
  nom?: string;
  prenom?: string;
  statutPEC?: StatutPEC;
  dateNaissance?: Date;
  sexe?: Sexe;
  email?: string | null;
  backOfficeFrontOffice?: BackOfficeFrontOffice;
  observationMatricule?: string | null;
  dateEntree?: Date;
  fonction?: string | null;
  categorieID?: string | null;
  structureID?: string | null;
  codeService?: string | null;
}

export class AgentSearchNameDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  value!: string;
}

export class AgentSearchFilterDto {
  @ApiPropertyOptional({ enum: BackOfficeFrontOffice })
  @IsOptional()
  @IsEnum(BackOfficeFrontOffice)
  backOfficeFrontOffice?: BackOfficeFrontOffice;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  codeDirection?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  codeService?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  codeAgence?: string;
}

export class AgentCreateMultipartDto extends AgentInputDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  image!: any;
}

export class AgentCardMultipartDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  image!: any;
}
