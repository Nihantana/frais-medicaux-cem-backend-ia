import {
  BadRequestException,
  Body,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { KeycloakAuthGuard } from '../auth/keycloak-auth.guard.js';
import { QuestionAssistantFactureDto, ReponseAssistantFactureDto } from './dtos/assistant-facture.dto.js';
import { AssistantGlobalService } from './assistant-global.service.js';
import { RequirePermissions } from '../auth/authorization.decorators.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { RequeteAuthentifiee } from '../auth/auth.types.js';
import { obtenirUtilisateurId } from '../facturation/shared/utilisateur-facture.js';

@ApiTags('Assistant global')
@Controller('assistant')
@RequirePermissions('assistant.use')
export class AssistantGlobalController {
  constructor(
    private readonly assistant: AssistantGlobalService,
    private readonly authorization: AuthorizationService,
  ) {}

  @Post('question')
  @UseGuards(KeycloakAuthGuard)
  @ApiCreatedResponse({ type: ReponseAssistantFactureDto })
  @ApiOperation({ summary: 'Poser une question sur l’ensemble des factures' })
  async questionner(
    @Body() donnees: QuestionAssistantFactureDto,
    @Req() requete: RequeteAuthentifiee,
  ): Promise<ReponseAssistantFactureDto> {
    const permissions = await this.authorization.obtenirPermissions(
      obtenirUtilisateurId(requete),
    );
    return this.assistant.repondre(
      donnees.question,
      permissions.has('invoices.read'),
    );
  }

  @Post('question-fichier')
  @UseGuards(KeycloakAuthGuard)
  @UseInterceptors(
    FileInterceptor('fichier', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['question', 'fichier'],
      properties: {
        question: { type: 'string', maxLength: 1000 },
        fichier: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({ type: ReponseAssistantFactureDto })
  @ApiResponse({ status: 413, description: 'Fichier supérieur à 10 Mo.' })
  @ApiResponse({ status: 422, description: 'Type ou signature du fichier invalide.' })
  @ApiOperation({
    summary: 'Poser une question sur un fichier joint',
    description:
      'Accepte un PDF, JPEG ou PNG de 10 Mo maximum. Le fichier est traité en mémoire et n’est pas conservé.',
  })
  questionnerAvecFichier(
    @Body() donnees: QuestionAssistantFactureDto,
    @UploadedFile() fichier: Express.Multer.File | undefined,
  ): Promise<ReponseAssistantFactureDto> {
    if (fichier === undefined) {
      throw new BadRequestException('Le champ fichier est obligatoire.');
    }
    return this.assistant.repondreAvecFichier(donnees.question, fichier);
  }
}
