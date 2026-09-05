import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Res,
} from '@nestjs/common';
import { GoogleDriveService } from './google-drive.service';
import { CreateGoogleDriveDto } from './dto/create-google-drive.dto';
import { UpdateGoogleDriveDto } from './dto/update-google-drive.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import { Response } from 'express';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { Roles } from '../admin/roles.decorator';

// Every route here writes to or reads from Google Drive. Upload was live and
// UNAUTHENTICATED, letting anyone push bytes to Drive outside R2 + Image
// Resizing; the rest were open too. Fail-closed behind an admin JWT — no
// customer/admin frontend calls these endpoints (verified: 0 references), so
// gating the whole controller is safe.
//
// An admin JWT alone was not enough: `RolesGuard` fails open where no `@Roles`
// is declared, so every authenticated admin down to `viewer` could push bytes
// to Drive. Because nothing calls this controller, the strictest tier costs
// nothing here.
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('superadmin')
@Controller('google-drive')
export class GoogleDriveController {
  constructor(private readonly googleDriveService: GoogleDriveService) {}

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Body('folderId') folderId: string,
  ) {
    const result = await this.googleDriveService.uploadFile(file, folderId);
    return {
      message: 'File uploaded successfully',
      file: result,
    };
  }

  // Serve image via backend proxy
  @Get('file/:id')
  async getFile(@Param('id') fileId: string, @Res() res: Response) {
    const driveRes = await this.googleDriveService.getFileStream(fileId);

    // detect MIME type จากชื่อไฟล์
    res.setHeader('Content-Type', 'image/png'); // หรือปรับตามจริง

    driveRes.data.pipe(res);
  }

  @Post()
  create(@Body() createGoogleDriveDto: CreateGoogleDriveDto) {
    return this.googleDriveService.create(createGoogleDriveDto);
  }

  @Get()
  findAll() {
    return this.googleDriveService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.googleDriveService.findOne(+id);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() updateGoogleDriveDto: UpdateGoogleDriveDto,
  ) {
    return this.googleDriveService.update(+id, updateGoogleDriveDto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.googleDriveService.remove(+id);
  }
}
