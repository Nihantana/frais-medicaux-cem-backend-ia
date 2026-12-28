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
  ActeImportUseCase,
  type ActeImportPreview,
  type ActeImportResult,
} from './use-cases/acte-import.js';

const acteImportFileInterceptor = createExcelImportInterceptor();

@ApiTags('imports')
@Controller('admin/imports/actes')
@UseGuards(KeycloakAuthGuard, RolesGuard)
@RequireRoles('ADMINISTRATEUR')
export class ActeImportController {
  constructor(private readonly importUseCase: ActeImportUseCase) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(acteImportFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fichier'],
      properties: { fichier: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'Prévisualiser un import Excel des actes et prestations.',
  })
  @ApiOkResponse({ description: 'Résultat de la validation du fichier.' })
  async preview(
    @UploadedFile() fichier: Express.Multer.File | undefined,
  ): Promise<ActeImportPreview> {
    if (!fichier) {
      throw new BadRequestException('Le fichier Excel est obligatoire.');
    }
    return this.importUseCase.preview(fichier.buffer, fichier.originalname);
  }

  @Post('apply')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(acteImportFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fichier', 'sha256', 'dateEffet'],
      properties: {
        fichier: { type: 'string', format: 'binary' },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
        dateEffet: { type: 'string', format: 'date' },
      },
    },
  })
  @ApiOperation({ summary: 'Importer atomiquement les actes prévisualisés.' })
  @ApiOkResponse({ description: 'Résultat de l’import.' })
  async apply(
    @UploadedFile() fichier: Express.Multer.File | undefined,
    @Body('sha256') sha256: string | undefined,
    @Body('dateEffet') dateEffet: string | undefined,
  ): Promise<ActeImportResult> {
    if (!fichier) {
      throw new BadRequestException('Le fichier Excel est obligatoire.');
    }
    if (!sha256) {
      throw new BadRequestException(
        'L’empreinte de prévisualisation est obligatoire.',
      );
    }
    if (!dateEffet || !/^\d{4}-\d{2}-\d{2}$/.test(dateEffet)) {
      throw new BadRequestException(
        'La date d’effet prévisualisée est obligatoire.',
      );
    }
    return this.importUseCase.apply(
      fichier.buffer,
      fichier.originalname,
      sha256,
      dateEffet,
    );
  }
}
