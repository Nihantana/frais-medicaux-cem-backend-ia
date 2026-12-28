import type {
  CreateAgentFamilyBase,
  UpdatePartialAgentFamilyBase,
} from './agent-family.types.js';
import type { Sexe } from '../../personne/personne.types.js';

export type CreateConjoint = CreateAgentFamilyBase;
export type UpdatePartialConjoint = UpdatePartialAgentFamilyBase;
export type ReadConjoint = {
  id: number;
  nom: string;
  prenom: string;
  dateNaissance: Date | null;
  sexe: Sexe;
  numConjoint: number;
  agentMatricule: number;
  carteSocialePath: string | null;
};

export type CreateConjointRecord = {
  id: number;
  agentMatricule: number;
  carteSocialePath: string | null;
  rangConjoint: number;
};
