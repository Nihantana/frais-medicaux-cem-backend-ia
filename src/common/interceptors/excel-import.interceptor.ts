import { BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { extname } from 'node:path';
import { memoryStorage } from 'multer';

export function createExcelImportInterceptor() {
  return FileInterceptor('fichier', {
    storage: memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_request, file, callback) => {
      if (extname(file.originalname).toLowerCase() !== '.xlsx') {
        callback(
          new BadRequestException(
            'Seuls les fichiers Excel .xlsx sont acceptés.',
          ),
          false,
        );
        return;
      }
      callback(null, true);
    },
  });
}
