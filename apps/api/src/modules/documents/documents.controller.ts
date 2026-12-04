import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type {
  ApiResponse,
  DocumentItemDto,
  OfficeEditorConfigResponse,
  RunSmartRulesResponse,
  SmartFolderRuleDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DocumentsService } from './documents.service';
import {
  CreateSmartFolderRuleDto,
  ListDocumentsQueryDto,
  PdfSignDto,
  UpdateDocumentTagsDto,
  UpdateSmartFolderRuleDto,
} from './dto/documents.dto';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  // ==========================================================================
  // 1. DOCUMENTS LIST
  // ==========================================================================

  @Get()
  @UseGuards(JwtAuthGuard)
  async listDocuments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListDocumentsQueryDto,
  ): Promise<ApiResponse<DocumentItemDto[]>> {
    const data = await this.documentsService.listDocuments(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // ==========================================================================
  // 2. SMART FOLDER RULES (registered before :fileId routes)
  // ==========================================================================

  @Get('rules')
  @UseGuards(JwtAuthGuard)
  async listRules(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<SmartFolderRuleDto[]>> {
    const data = await this.documentsService.listRules(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('rules')
  @UseGuards(JwtAuthGuard)
  async createRule(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSmartFolderRuleDto,
  ): Promise<ApiResponse<SmartFolderRuleDto>> {
    const data = await this.documentsService.createRule(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('rules/run')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async runRules(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<RunSmartRulesResponse>> {
    const data = await this.documentsService.runRules(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('rules/:id')
  @UseGuards(JwtAuthGuard)
  async updateRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateSmartFolderRuleDto,
  ): Promise<ApiResponse<SmartFolderRuleDto>> {
    const data = await this.documentsService.updateRule(user, id, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('rules/:id')
  @UseGuards(JwtAuthGuard)
  async deleteRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<{ deleted: true }>> {
    const data = await this.documentsService.deleteRule(user, id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // ==========================================================================
  // 3. ONLYOFFICE / COLLABORA TOKEN ENDPOINTS (no JwtAuthGuard; signed tokens)
  // ==========================================================================

  @Get('office-file/:token')
  async streamOfficeFile(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.documentsService.getOfficeFileStream(token);

    const encodedName = encodeURIComponent(payload.fileName);
    const asciiName = payload.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");

    res.setHeader('Content-Type', payload.mimeType);
    res.setHeader('Content-Length', payload.sizeBytes);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
    );

    return new StreamableFile(payload.stream);
  }

  @Post('office-callback/:token')
  @HttpCode(HttpStatus.OK)
  async officeCallback(
    @Param('token') token: string,
    @Headers('authorization') authorizationHeader: string | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<{ error: number }> {
    return this.documentsService.handleOfficeCallback(
      token,
      authorizationHeader,
      body ?? {},
    );
  }

  // ==========================================================================
  // 4. DOCUMENT-SPECIFIC OPERATIONS (:fileId)
  // ==========================================================================

  @Patch(':fileId/tags')
  @UseGuards(JwtAuthGuard)
  async updateTags(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() dto: UpdateDocumentTagsDto,
  ): Promise<ApiResponse<DocumentItemDto>> {
    const data = await this.documentsService.updateDocumentTags(
      user,
      fileId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':fileId/sign-pdf')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async signPdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() dto: PdfSignDto,
  ): Promise<ApiResponse<DocumentItemDto>> {
    const data = await this.documentsService.signPdf(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':fileId/office-config')
  @UseGuards(JwtAuthGuard)
  async getOfficeConfig(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<OfficeEditorConfigResponse>> {
    const host = req.get('host');
    const fallbackApiBaseUrl = host ? `${req.protocol}://${host}` : undefined;
    const data = await this.documentsService.getOfficeConfig(
      user,
      fileId,
      fallbackApiBaseUrl,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
