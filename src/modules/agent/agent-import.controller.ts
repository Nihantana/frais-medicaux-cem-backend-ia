import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { createExcelImportInterceptor } from '../../common/interceptors/excel-import.interceptor.js';
import { KeycloakAuthGuard } from '../auth/keycloak-auth.guard.js';
import { RequireRoles } from '../auth/authorization.decorators.js';
import { RolesGuard } from '../auth/roles.guard.js';
import {
  AgentImportUseCase,
  type AgentImportPreview,
  type AgentImportResult,
} from './use-cases/agent-import.js';

const importFileInterceptor = createExcelImportInterceptor();

@ApiTags('imports')
@Controller('admin/imports/agents')
@UseGuards(KeycloakAuthGuard, RolesGuard)
@RequireRoles('ADMINISTRATEUR')
export class AgentImportController {
  constructor(private readonly importUseCase: AgentImportUseCase) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(importFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fichier'],
      properties: { fichier: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({ summary: 'Prévisualiser un import Excel des agents.' })
  @ApiOkResponse({ description: 'Résultat de l’analyse du fichier.' })
  async preview(
    @UploadedFile() fichier: Express.Multer.File | undefined,
  ): Promise<AgentImportPreview> {
    if (!fichier) {
      throw new BadRequestException('Le fichier Excel est obligatoire.');
    }
    return this.importUseCase.preview(fichier.buffer, fichier.originalname);
  }

  @Post('apply')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(importFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fichier', 'sha256'],
      properties: {
        fichier: { type: 'string', format: 'binary' },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
  })
  @ApiOperation({
    summary: 'Importer les agents depuis le fichier prévisualisé.',
  })
  @ApiOkResponse({ description: 'Résultat de l’import.' })
  async apply(
    @UploadedFile() fichier: Express.Multer.File | undefined,
    @Body('sha256') sha256: string | undefined,
  ): Promise<AgentImportResult> {
    if (!fichier) {
      throw new BadRequestException('Le fichier Excel est obligatoire.');
    }
    if (!sha256) {
      throw new BadRequestException(
        'L’empreinte de prévisualisation est obligatoire.',
      );
    }
    return this.importUseCase.apply(
      fichier.buffer,
      fichier.originalname,
      sha256,
    );
  }
}
