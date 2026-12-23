import { Logger } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthorizationService } from '../../auth/authorization.service.js';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service.js';
import type { StatutFacture } from '../../../generated/prisma/enums.js';

const SALLE_FACTURES = 'factures';

export type FactureActualisee = {
  factureId: number;
  statut: StatutFacture;
};

@WebSocketGateway({ namespace: 'factures', cors: { origin: true } })
export class FactureActualisationGateway {
  private readonly logger = new Logger(FactureActualisationGateway.name);

  @WebSocketServer()
  private server!: Server;

  constructor(
    private readonly authentification: KeycloakAuthService,
    private readonly authorization: AuthorizationService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const token = client.handshake.auth.token;
    if (typeof token !== 'string' || token.trim() === '') {
      client.disconnect(true);
      return;
    }

    try {
      const utilisateur = await this.authentification.authentifier(token);
      const permissions = await this.authorization.obtenirPermissions(
        utilisateur.id,
      );
      if (
        !permissions.has('invoices.read') &&
        !permissions.has('invoices.write')
      ) {
        client.disconnect(true);
        return;
      }
      await client.join(SALLE_FACTURES);
    } catch (error) {
      this.logger.warn(
        `Connexion temps réel factures refusée (${client.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      client.disconnect(true);
    }
  }

  publier(facture: FactureActualisee): void {
    try {
      this.server.to(SALLE_FACTURES).emit('facture:actualisee', facture);
    } catch (error) {
      this.logger.error(
        `Échec de diffusion du statut de la facture ${facture.factureId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
