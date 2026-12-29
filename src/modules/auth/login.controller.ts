import { Body, Controller, HttpCode, HttpStatus, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConnexionDto } from './dtos/connexion.dto.js';
import { LocalAuthService } from './local-auth.service.js';

@ApiTags('Authentification')
@Controller('auth')
export class LoginController {
  constructor(private readonly auth: LocalAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @ApiOperation({ summary: 'Ouvrir une session avec un email et un mot de passe' })
  @ApiOkResponse()
  login(@Body() donnees: ConnexionDto) {
    return this.auth.connecter(donnees.email, donnees.password);
  }
}
