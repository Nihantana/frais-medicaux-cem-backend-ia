import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { env } from '../../common/settings/env.validator.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import type { UtilisateurAuthentifie } from './auth.types.js';

interface AuthPayload extends JWTPayload {
  sub: string;
}

@Injectable()
export class LocalAuthService {
  private readonly secret = new TextEncoder().encode(env.AUTH_JWT_SECRET);

  constructor(private readonly prisma: PrismaService) {}

  async connecter(email: string, password: string): Promise<{ accessToken: string; user: UtilisateurAuthentifie }> {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: {
        id: true, nom: true, email: true, passwordHash: true, mustChangePassword: true, photoPath: true,
        rolesAssignees: { select: { role: { select: { code: true } } } },
      },
    });
    if (utilisateur?.email === null || utilisateur?.email === undefined || utilisateur.passwordHash === null) {
      throw new UnauthorizedException('Email ou mot de passe incorrect.');
    }
    const valide = await argon2.verify(utilisateur.passwordHash, password).catch(() => false);
    if (!valide) throw new UnauthorizedException('Email ou mot de passe incorrect.');
    const user = this.toUser(utilisateur);
    const accessToken = await new SignJWT({ type: 'access' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(String(user.id))
      .setIssuedAt()
      .setExpirationTime(env.AUTH_JWT_EXPIRES_IN)
      .sign(this.secret);
    return { accessToken, user };
  }

  async authentifier(token: string): Promise<UtilisateurAuthentifie> {
    try {
      const { payload } = await jwtVerify<AuthPayload>(token, this.secret, {
        algorithms: ['HS256'],
        requiredClaims: ['sub', 'exp', 'iat'],
      });
      const id = Number(payload.sub);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Sujet JWT invalide.');
      const utilisateur = await this.prisma.utilisateur.findUnique({
        where: { id },
        select: {
          id: true, nom: true, email: true, mustChangePassword: true, photoPath: true,
          rolesAssignees: { select: { role: { select: { code: true } } } },
        },
      });
      if (utilisateur?.email === null || utilisateur?.email === undefined) throw new Error('Utilisateur introuvable.');
      return this.toUser(utilisateur);
    } catch {
      throw new UnauthorizedException('La session est invalide ou expirée.');
    }
  }

  async changerMotDePasse(userId: number, actuel: string, nouveau: string): Promise<void> {
    if (nouveau.length < 8) throw new UnauthorizedException('Le nouveau mot de passe doit contenir au moins 8 caractères.');
    const utilisateur = await this.prisma.utilisateur.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    if (utilisateur?.passwordHash === null || utilisateur?.passwordHash === undefined) throw new UnauthorizedException('Mot de passe actuel invalide.');
    const valide = await argon2.verify(utilisateur.passwordHash, actuel).catch(() => false);
    if (!valide) throw new UnauthorizedException('Mot de passe actuel invalide.');
    await this.prisma.utilisateur.update({ where: { id: userId }, data: { passwordHash: await argon2.hash(nouveau), mustChangePassword: false } });
  }

  private toUser(utilisateur: {
    id: number; nom: string; email: string | null; photoPath: string | null; mustChangePassword: boolean;
    rolesAssignees: { role: { code: string } }[];
  }): UtilisateurAuthentifie {
    if (utilisateur.email === null) throw new UnauthorizedException('Adresse email manquante.');
    return {
      id: utilisateur.id, nom: utilisateur.nom, email: utilisateur.email,
      roles: utilisateur.rolesAssignees.map(({ role }) => role.code),
      hasPhoto: utilisateur.photoPath !== null,
      mustChangePassword: utilisateur.mustChangePassword,
    };
  }
}
