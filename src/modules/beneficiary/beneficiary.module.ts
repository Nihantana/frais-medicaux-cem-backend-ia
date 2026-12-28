import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module.js';
import { StorageModule } from '../../infrastructure/storage/storage.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { BeneficiaryImportController } from './beneficiary-import.controller.js';
import { BeneficiaryController } from './beneficiary.controller.js';
import { BeneficiaryRepository } from './repositories/beneficiary.repository.js';
import { BeneficiaryImportUseCase } from './use-cases/beneficiary-import.js';
import { ReadBeneficiaryUseCase } from './use-cases/beneficiary.read.js';
import { UpdateBeneficiaryUseCase } from './use-cases/beneficiary.update.js';

@Module({
  imports: [PrismaModule, StorageModule, AuthModule],
  controllers: [BeneficiaryController, BeneficiaryImportController],
  providers: [
    BeneficiaryRepository,
    BeneficiaryImportUseCase,
    ReadBeneficiaryUseCase,
    UpdateBeneficiaryUseCase,
  ],
  exports: [BeneficiaryRepository],
})
export class BeneficiaryModule {}
