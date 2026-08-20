import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ArchiveLegalDocumentDto,
  CancelLegalVersionDto,
  CreateLegalDocumentDto,
  CreateNextLegalDraftDto,
  PublishLegalDraftDto,
  UpdateLegalDraftDto,
} from './dto/legal-document.dto';
import { LegalDocumentService } from './legal-document.service';

@ApiTags('Legal Documents (admin)')
@Controller('admin/legal-documents')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class LegalDocumentAdminController {
  constructor(private readonly service: LegalDocumentService) {}

  @Get()
  @Roles('support')
  list() {
    return this.service.getAdminDocuments();
  }

  @Post()
  @Roles('support')
  @RequirePermission('legal:manage')
  create(@Body() dto: CreateLegalDocumentDto, @Req() request: Request) {
    return this.service.createDocument(dto, requireAdminActor(request));
  }

  @Post(':slug/drafts')
  @Roles('support')
  @RequirePermission('legal:manage')
  createNextDraft(
    @Param('slug') slug: string,
    @Body() dto: CreateNextLegalDraftDto,
    @Req() request: Request,
  ) {
    return this.service.createNextDraft(slug, dto, requireAdminActor(request));
  }

  @Patch(':slug/drafts/:id')
  @Roles('support')
  @RequirePermission('legal:manage')
  updateDraft(
    @Param('slug') slug: string,
    @Param('id') id: string,
    @Body() dto: UpdateLegalDraftDto,
    @Req() request: Request,
  ) {
    return this.service.updateDraft(slug, id, dto, requireAdminActor(request));
  }

  @Post(':slug/drafts/:id/publish')
  @Roles('superadmin')
  @RequirePermission('legal:publish')
  publish(
    @Param('slug') slug: string,
    @Param('id') id: string,
    @Body() dto: PublishLegalDraftDto,
    @Req() request: Request,
  ) {
    return this.service.publishDraft(slug, id, dto, requireAdminActor(request));
  }

  @Post(':slug/versions/:version/cancel')
  @Roles('superadmin')
  @RequirePermission('legal:publish')
  cancel(
    @Param('slug') slug: string,
    @Param('version') version: string,
    @Body() dto: CancelLegalVersionDto,
    @Req() request: Request,
  ) {
    return this.service.cancelScheduled(
      slug,
      version,
      dto,
      requireAdminActor(request),
    );
  }

  @Post(':slug/archive')
  @Roles('superadmin')
  @RequirePermission('legal:publish')
  archive(
    @Param('slug') slug: string,
    @Body() dto: ArchiveLegalDocumentDto,
    @Req() request: Request,
  ) {
    return this.service.archiveDocument(slug, dto, requireAdminActor(request));
  }
}
