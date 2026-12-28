import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module.js';
import { PlafondModule } from '../plafond/plafond.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ActeController } from './acte.controller.js';
import { ActeImportController } from './acte-import.controller.js';
import { ActeRepository } from './repositories/acte.repository.js';
import { CategorieActeRepository } from '../categorie-acte/repositories/categorie-acte.repository.js';
import { CreateActeUseCase } from './use-cases/acte.create.js';
import { CreateActeWithCeilingsUseCase } from './use-cases/acte-create-with-ceilings.use-case.js';
import { DeleteActeUseCase } from './use-cases/acte.delete.js';
import { ReadActeUseCase } from './use-cases/acte.read.js';
import { UpdateActeUseCase } from './use-cases/acte.update.js';
import { ActeImportUseCase } from './use-cases/acte-import.js';

@Module({
  imports: [PrismaModule, PlafondModule, AuthModule],
  controllers: [ActeController, ActeImportController],
  providers: [
    ActeRepository,
    CategorieActeRepository,
    CreateActeUseCase,
    CreateActeWithCeilingsUseCase,
    ReadActeUseCase,
    UpdateActeUseCase,
    ActeImportUseCase,
    DeleteActeUseCase,
  ],
  exports: [ActeRepository],
})
export class ActeModule {}
