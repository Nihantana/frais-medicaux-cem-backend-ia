import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ChangerMotDePasseDto {
  @IsString()
  @IsNotEmpty({ message: 'Le mot de passe actuel est obligatoire.' })
  motDePasseActuel!: string;

  @IsString()
  @IsNotEmpty({ message: 'Le nouveau mot de passe est obligatoire.' })
  @MaxLength(128)
  nouveauMotDePasse!: string;
}

export class ModifierProfilDto {
  @IsString()
  @IsNotEmpty({ message: 'Le nom affiché est obligatoire.' })
  @MaxLength(120)
  nom!: string;
}
