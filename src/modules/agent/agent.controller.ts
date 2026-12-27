import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Patch,
  Delete,
  UploadedFile,
  UseInterceptors,
  Param,
  ParseIntPipe,
  Get,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ImageUploadInterceptor } from '../../common/interceptors/image-upload.interceptor.js';
import { createImageFilePipe } from '../../common/pipes/image-file.pipe.js';
import { FileStorageService } from '../../infrastructure/storage/file-storage.service.js';
import {
  AgentInputDto,
  AgentUpdateDto,
  AgentSearchNameDto,
  AgentSearchFilterDto,
  AgentCreateMultipartDto,
  AgentCardMultipartDto,
} from './dtos/agent.dto.js';
import { SaveAgentUseCase } from './use-cases/agent.save.js';
import { UpdateAgentUseCase } from './use-cases/agent.update.js';
import { GetAgentCardUseCase } from './use-cases/agent.get-card.js';
import type {
  AgentUpdatePartial,
  AgentUpdateProfCard,
} from './types/use-case.agent.types.js';
import { DeleteAgentUseCase } from './use-cases/agent.delete.js';
import { ReadAgentUseCase } from './use-cases/agent.read.js';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { ApiProduces } from '@nestjs/swagger';
import { BackOfficeFrontOffice } from './types/agent.enum.types.js';
import {
  AgentDeletionRequestResponseDto,
  AgentResponseDto,
} from './dtos/agent-response.dto.js';
import {
  RequirePermissions,
  RequireResourcePermissions,
} from '../auth/authorization.decorators.js';

@Controller('agents')
@RequireResourcePermissions('agents.read', 'agents.write')
export class AgentController {
  constructor(
    private readonly saveAgentUseCase: SaveAgentUseCase,
    private readonly fileStorage: FileStorageService,
    private readonly updateAgentUseCase: UpdateAgentUseCase,
    private readonly deleteAgentUseCase: DeleteAgentUseCase,
    private readonly readAgentUseCase: ReadAgentUseCase,
    private readonly getAgentCardUseCase: GetAgentCardUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ description: 'Agent créé.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: AgentCreateMultipartDto })
  @UseInterceptors(ImageUploadInterceptor('image'))
  async create(
    @Body() dto: AgentInputDto,
    @UploadedFile(createImageFilePipe()) image: Express.Multer.File,
  ): Promise<void> {
    const carteProfessionnellePath = await this.fileStorage.saveImage(
      image,
      'carteProfessionnelle',
    );

    try {
      await this.saveAgentUseCase.execute({ ...dto, carteProfessionnellePath });
    } catch (error) {
      await this.fileStorage.deleteImage(carteProfessionnellePath);
      throw error;
    }
  }

  @Patch(':matricule')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Agent mis à jour.' })
  async update(
    @Param('matricule', ParseIntPipe) matricule: number,
    @Body() dto: AgentUpdateDto,
  ): Promise<void> {
    const inputUseCase: AgentUpdatePartial = {
      ...dto,
      matricule,
    };

    await this.updateAgentUseCase.updatePartial(inputUseCase);
  }

  @Patch(':matricule/card')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Carte professionnelle mise à jour.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: AgentCardMultipartDto })
  @UseInterceptors(ImageUploadInterceptor('image'))
  async updateProfessionalCard(
    @Param('matricule', ParseIntPipe) matricule: number,
    @UploadedFile(createImageFilePipe()) image: Express.Multer.File,
  ): Promise<void> {
    const carteProfessionnellePath = await this.fileStorage.saveImage(
      image,
      'carteProfessionnelle',
    );
    const inputUseCase: AgentUpdateProfCard = {
      matricule,
      carteProfessionnellePath,
    };

    try {
      await this.updateAgentUseCase.updateProfessionalCard(inputUseCase);
    } catch (error) {
      await this.fileStorage.deleteImage(carteProfessionnellePath);
      throw error;
    }
  }

  @Delete(':matricule')
  @RequirePermissions('deletions.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Demande de suppression enregistrée.' })
  async requestDeletion(@Param('matricule', ParseIntPipe) matricule: number) {
    await this.deleteAgentUseCase.request(matricule);
  }

  @Post(':matricule/deletion-validation')
  @RequirePermissions('deletions.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Suppression validée.' })
  async validateDeletion(@Param('matricule', ParseIntPipe) matricule: number) {
    await this.deleteAgentUseCase.validate(matricule);
  }

  @Post(':matricule/deletion-rejection')
  @RequirePermissions('deletions.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Demande de suppression rejetée.' })
  async rejectDeletion(@Param('matricule', ParseIntPipe) matricule: number) {
    await this.deleteAgentUseCase.reject(matricule);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentResponseDto, isArray: true })
  async findAll(): Promise<AgentResponseDto[]> {
    return await this.readAgentUseCase.findAll();
  }

  @Get('deletion-requests')
  @RequirePermissions('deletions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentDeletionRequestResponseDto, isArray: true })
  async findDeletionRequests(): Promise<AgentDeletionRequestResponseDto[]> {
    return this.readAgentUseCase.findDeletionRequests();
  }

  @Get('search')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentResponseDto, isArray: true })
  @ApiQuery({
    name: 'backOfficeFrontOffice',
    required: false,
    enum: BackOfficeFrontOffice,
  })
  @ApiQuery({ name: 'codeDirection', required: false, type: String })
  @ApiQuery({ name: 'codeService', required: false, type: String })
  @ApiQuery({ name: 'codeAgence', required: false, type: String })
  async search(
    @Query() filter: AgentSearchFilterDto,
  ): Promise<AgentResponseDto[]> {
    return await this.readAgentUseCase.findByFilter(filter);
  }

  @Get('search/last-name')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentResponseDto, isArray: true })
  @ApiQuery({
    name: 'value',
    required: true,
    type: String,
    description: 'Nom à rechercher',
  })
  async findByLastName(
    @Query() query: AgentSearchNameDto,
  ): Promise<AgentResponseDto[]> {
    return await this.readAgentUseCase.findByLastName(query.value);
  }

  @Get('search/first-name')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentResponseDto, isArray: true })
  @ApiQuery({
    name: 'value',
    required: true,
    type: String,
    description: 'Prénom à rechercher',
  })
  async findByFirstName(
    @Query() query: AgentSearchNameDto,
  ): Promise<AgentResponseDto[]> {
    return await this.readAgentUseCase.findByFirstName(query.value);
  }

  @Get('search/name')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AgentResponseDto, isArray: true })
  @ApiQuery({
    name: 'value',
    required: true,
    type: String,
    description: 'Nom et/ou prénom à rechercher',
  })
  async findByName(
    @Query() query: AgentSearchNameDto,
  ): Promise<AgentResponseDto[]> {
    return await this.readAgentUseCase.findByName(query.value);
  }

  @Get(':matricule/card')
  @HttpCode(HttpStatus.OK)
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  @ApiOkResponse({
    description: 'Carte professionnelle diffusée en tant que fichier image.',
    schema: { type: 'string', format: 'binary' },
  })
  async getProfessionalCard(
    @Param('matricule', ParseIntPipe) matricule: number,
  ): Promise<StreamableFile> {
    const { stream, mimeType, fileName } =
      await this.getAgentCardUseCase.execute(matricule);

    return new StreamableFile(stream, {
      type: mimeType,
      disposition: `inline; filename="${fileName}"`,
    });
  }
}
