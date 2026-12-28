import type {
  CreateAgentFamilyBase,
  UpdatePartialAgentFamilyBase,
} from './agent-family.types.js';
import type { Sexe } from '../../personne/personne.types.js';

export type CreateEnfant = CreateAgentFamilyBase;
export type UpdatePartialEnfant = UpdatePartialAgentFamilyBase;
export type ReadEnfant = {
  id: number;
  nom: string;
  prenom: string;
  dateNaissance: Date | null;
  sexe: Sexe;
  numEnfant: number;
  agentMatricule: number;
  carteSocialePath: string | null;
};

export type CreateEnfantRecord = {
  id: number;
  agentMatricule: number;
  carteSocialePath: string | null;
  rangEnfant: number;
};
