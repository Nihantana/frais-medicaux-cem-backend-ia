import { Injectable, NotFoundException } from '@nestjs/common';
import { FileStorageService } from '../../../infrastructure/storage/file-storage.service.js';
import {
  AttestationRepository,
  formatAttestationDownloadFilename,
} from '../repositories/attestation.repository.js';
import { AttestationPdfService } from '../services/attesatation-pdf.service.js';

@Injectable()
export class PreviewAttestation {
  constructor(
    private readonly attestationRepository: AttestationRepository,
    private readonly fileStorage: FileStorageService,
    private readonly pdfService: AttestationPdfService,
  ) {}

  async execute(id: number): Promise<Buffer> {
    const pdf = await this.getPdf(id);
    return this.pdfService.renderFirstPageAsPng(pdf);
  }

  async download(id: number): Promise<{ pdf: Buffer; filename: string }> {
    const attestation = await this.attestationRepository.findById(id);
    const pdf = await this.readPdf(attestation.attestationPath);
    return {
      pdf,
      filename: formatAttestationDownloadFilename(
        attestation.id,
        attestation.createdAt,
        attestation.idpBeneficiaire,
      ),
    };
  }

  private async getPdf(id: number): Promise<Buffer> {
    const attestation = await this.attestationRepository.findById(id);
    return this.readPdf(attestation.attestationPath);
  }

  private async readPdf(attestationPath: string | null): Promise<Buffer> {
    if (!attestationPath) {
      throw new NotFoundException('Attestation not found');
    }

    const pdf = await this.fileStorage.readPdf(attestationPath);
    if (!pdf) throw new NotFoundException('PDF file not found');

    return pdf;
  }
}
