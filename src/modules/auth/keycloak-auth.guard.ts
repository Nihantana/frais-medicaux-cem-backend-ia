import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { RequeteAuthentifiee } from './auth.types.js';
import { LocalAuthService } from './local-auth.service.js';

@Injectable()
export class KeycloakAuthGuard implements CanActivate {
  constructor(private readonly auth: LocalAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & RequeteAuthentifiee>();
    if (request.user !== undefined) return true;
    const authorization = request.headers.authorization;
    if (authorization === undefined || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException(
        'Un jeton Bearer est requis pour cette ressource.',
      );
    }
    const token = authorization.slice('Bearer '.length).trim();
    if (token === '') {
      throw new UnauthorizedException('Le jeton Bearer est vide.');
    }
    request.user = await this.auth.authentifier(token);
    if (
      request.user.mustChangePassword &&
      request.path !== '/auth/me' &&
      request.path !== '/auth/me/password'
    ) {
      throw new ForbiddenException(
        'Vous devez modifier votre mot de passe avant de continuer.',
      );
    }
    return true;
  }
}
