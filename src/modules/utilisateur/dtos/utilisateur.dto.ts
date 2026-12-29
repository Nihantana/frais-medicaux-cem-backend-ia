import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsArray,
  ArrayNotEmpty,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
  Matches,
} from 'class-validator';

const nettoyerNom = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const nettoyerEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreerUtilisateurDto {
  @Transform(nettoyerNom)
  @IsString({ message: 'Le nom doit être une chaîne de caractères.' })
  @IsNotEmpty({ message: 'Le nom est obligatoire.' })
  @Matches(/\S/, { message: 'Le nom ne peut pas être vide.' })
  nom!: string;

  @Transform(nettoyerEmail)
  @IsEmail({}, { message: 'L’adresse email est invalide.' })
  email!: string;

  @IsString({ message: 'Le mot de passe doit être une chaîne.' })
  @IsNotEmpty({ message: 'Le mot de passe initial est obligatoire.' })
  @MinLength(8, { message: 'Le mot de passe doit contenir au moins 8 caractères.' })
  motDePasse!: string;

  @IsOptional()
  @IsArray({ message: 'roles doit être un tableau.' })
  @ArrayNotEmpty({ message: 'Au moins un rôle doit être fourni.' })
  @IsString({ each: true, message: 'Chaque rôle doit être une chaîne.' })
  roles?: string[];
}

export class ModifierUtilisateurDto {
  @IsOptional()
  @Transform(nettoyerNom)
  @IsString({ message: 'Le nom doit être une chaîne de caractères.' })
  @IsNotEmpty({ message: 'Le nom ne peut pas être vide.' })
  @Matches(/\S/, { message: 'Le nom ne peut pas être vide.' })
  nom?: string;

  @IsOptional()
  @Transform(nettoyerEmail)
  @IsEmail({}, { message: 'L’adresse email est invalide.' })
  email?: string;

  @IsOptional()
  @IsArray({ message: 'roles doit être un tableau.' })
  @ArrayNotEmpty({ message: 'Au moins un rôle doit être fourni.' })
  @IsString({ each: true, message: 'Chaque rôle doit être une chaîne.' })
  roles?: string[];
}
