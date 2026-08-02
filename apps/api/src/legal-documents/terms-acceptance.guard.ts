import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LegalDocumentService } from './legal-document.service';
import {
  TERMS_ACCESS_KEY,
  type TermsAccessClassification,
} from './terms-access.decorator';

@Injectable()
export class TermsAcceptanceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly legalDocuments: LegalDocumentService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const classification = this.reflector.getAllAndOverride<
      TermsAccessClassification | undefined
    >(TERMS_ACCESS_KEY, [context.getHandler(), context.getClass()]);
    if (!classification) {
      throw new InternalServerErrorException(
        'Terms access classification is missing',
      );
    }
    if (classification === 'essential') return true;

    const request = context
      .switchToHttp()
      .getRequest<{ user?: { sub?: string } }>();
    const userId = request.user?.sub;
    if (!userId) throw new UnauthorizedException('Missing authenticated user');
    const status = await this.legalDocuments.acceptanceStatus(userId);
    if (status.required) {
      throw new HttpException(
        {
          statusCode: 428,
          code: 'TERMS_REACCEPTANCE_REQUIRED',
          message: 'Review and accept the current Terms to continue.',
          current: status.current,
        },
        428,
      );
    }
    return true;
  }
}
