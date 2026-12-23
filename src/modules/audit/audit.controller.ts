import {
  Controller,
  Get,
  MessageEvent,
  Query,
  Sse,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { interval, map, merge, Observable } from 'rxjs';
import { KeycloakAuthGuard } from '../auth/keycloak-auth.guard.js';
import { AdministrateurGuard } from '../utilisateur/guards/administrateur.guard.js';
import { AuditQueryDto } from './dtos/audit-query.dto.js';
import { AuditService } from './audit.service.js';
import { RequirePermissions } from '../auth/authorization.decorators.js';

@ApiTags('Audit')
@Controller('audit')
@UseGuards(KeycloakAuthGuard, AdministrateurGuard)
@RequirePermissions('audit.read')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get('actions/export')
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'Export CSV des actions filtrées.' })
  async exportActions(
    @Query() query: AuditQueryDto,
  ): Promise<StreamableFile> {
    const contenu = await this.audit.exportActions(query);
    return new StreamableFile(Buffer.from(contenu, 'utf8'), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="journal-audit.csv"',
    });
  }

  @Get('actions')
  @ApiOkResponse()
  @ApiOperation({
    summary: 'Consulter le journal des actions',
    description:
      'Retourne les écritures authentifiées, sans corps ni paramètres de requête.',
  })
  listActions(@Query() query: AuditQueryDto) {
    return this.audit.listActions(query);
  }

  @Sse('actions/stream')
  streamActions(): Observable<MessageEvent> {
    return merge(
      this.audit.watchActions().pipe(
        map((action) => ({
          id: String(action.id),
          type: 'audit-action',
          data: action,
        })),
      ),
      interval(20_000).pipe(
        map(() => ({ type: 'heartbeat', data: { timestamp: Date.now() } })),
      ),
    );
  }

  @Get('sessions')
  @ApiOkResponse()
  @ApiOperation({
    summary: 'Consulter les sessions Keycloak',
    description:
      'Retourne les utilisateurs locaux et leur statut de session active pour le client de l’application.',
  })
  listSessions() {
    return this.audit.listUserSessions();
  }
}
