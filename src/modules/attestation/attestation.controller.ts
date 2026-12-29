import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DeleteAttestationUseCase } from './use-cases/attestation.delete.js';
import { ReadAttestationUseCase } from './use-cases/attestation.read.js';
import { ReviewAttestationUseCase } from './use-cases/attestation.review.js';
import { SaveAttestationUseCase } from './use-cases/attestation.save.js';
import { UpdateAttestationUseCase } from './use-cases/attestation.update.js';
import { CreateAttestationDto } from './dtos/create-attestation.dto.js';
import { UpdatePartialAttestationDto } from './dtos/update-attestation.dto.js';
import { PreviewAttestation } from './use-cases/attestation.preview.js';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { AttestationResponseDto } from './dtos/attestation-response.dto.js';
import {
  RequirePermissions,
  RequireResourcePermissions,
} from '../auth/authorization.decorators.js';
import type { RequeteAuthentifiee } from '../auth/auth.types.js';
import { AttestationStatisticsQueryDto } from './dtos/attestation-statistics.dto.js';
import { AttestationStatisticsService } from './attestation-statistics.service.js';

@Controller('attestations')
@RequireResourcePermissions('attestations.read', 'attestations.write')
export class AttestationController {
  constructor(
    private readonly attestationDeleteUseCase: DeleteAttestationUseCase,
    private readonly attestationReadUseCase: ReadAttestationUseCase,
    private readonly attestationReviewUseCase: ReviewAttestationUseCase,
    private readonly attestationSaveUseCase: SaveAttestationUseCase,
    private readonly attestationUpdateUseCase: UpdateAttestationUseCase,
    private readonly attestationPreviewUseCase: PreviewAttestation,
    private readonly statistics: AttestationStatisticsService,
  ) {}

  @Get('statistics')
  @RequirePermissions('attestations.reporting')
  @ApiOkResponse()
  statisticsData(@Query() query: AttestationStatisticsQueryDto) {
    return this.statistics.obtenir(query);
  }

  @Get('statistics/export')
  @RequirePermissions('attestations.reporting')
  async exportStatistics(
    @Query() query: AttestationStatisticsQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const workbook = await this.statistics.exporter(query);
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', 'attachment; filename="statistiques-prises-en-charge.xlsx"');
    return new StreamableFile(workbook);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ description: 'Attestation créée.' })
  async create(
    @Body() dto: CreateAttestationDto,
    @Req() request: Request & RequeteAuthentifiee,
  ): Promise<void> {
    await this.attestationSaveUseCase.execute(
      dto,
      request.user!.id,
      request.user!.nom,
    );
  }

  @Patch(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Attestation mise à jour.' })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePartialAttestationDto,
  ) {
    await this.attestationUpdateUseCase.execute(id, dto);
  }

  @Patch(':id/approval')
  @RequirePermissions('attestations.validate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Attestation approuvée.' })
  async approve(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: Request & RequeteAuthentifiee,
  ) {
    await this.attestationReviewUseCase.approve(
      id,
      request.user!.id,
      request.user!.nom,
    );
  }

  @Patch(':id/rejection')
  @RequirePermissions('attestations.validate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Attestation rejetée.' })
  async reject(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: Request & RequeteAuthentifiee,
  ) {
    await this.attestationReviewUseCase.reject(
      id,
      request.user!.id,
      request.user!.nom,
    );
  }

  @Delete(':id')
  @RequirePermissions('deletions.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Attestation supprimée.' })
  async delete(@Param('id', ParseIntPipe) id: number) {
    await this.attestationDeleteUseCase.execute(id);
  }

  @Get('/')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AttestationResponseDto, isArray: true })
  async findAll(): Promise<AttestationResponseDto[]> {
    return await this.attestationReadUseCase.findAll();
  }

  @Get('beneficiaries/:idp')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AttestationResponseDto, isArray: true })
  async findByBeneficiary(
    @Param('idp') idp: string,
  ): Promise<AttestationResponseDto[]> {
    return await this.attestationReadUseCase.findByBeneficiaryIdp(idp);
  }

  @Get(':id/preview')
  @HttpCode(HttpStatus.OK)
  @ApiProduces('image/png')
  @ApiOkResponse({
    description: 'Aperçu de l’attestation au format PNG.',
    schema: { type: 'string', format: 'binary' },
  })
  async preview(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StreamableFile> {
    const image = await this.attestationPreviewUseCase.execute(id);
    return new StreamableFile(image, {
      type: 'image/png',
      disposition: `inline; filename="attestation-${id}.png"`,
    });
  }

  @Get(':id/download')
  @HttpCode(HttpStatus.OK)
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'Fichier PDF de l’attestation.',
    schema: { type: 'string', format: 'binary' },
  })
  async download(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StreamableFile> {
    const { pdf, filename } = await this.attestationPreviewUseCase.download(id);
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
    });
  }
}
