import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { extractRequestMeta } from '../../common/request-ip.util';
import type {
  ApiResponse,
  ContactItemDto,
  FileCommentDto,
  PublicLinkDto,
  ShareAclItemDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  AddContactDto,
  CreateCommentDto,
  CreatePublicLinkDto,
  CreateShareAclDto,
  ListCommentsQueryDto,
  RespondContactDto,
  UpdateShareAclDto,
} from './dto/sharing.dto';
import { SharingService, type SharingRequestMeta } from './sharing.service';

@Controller('sharing')
@UseGuards(JwtAuthGuard)
export class SharingController {
  constructor(private readonly sharingService: SharingService) {}

  // --- CONTACTS ---

  @Get('contacts')
  async listContacts(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ContactItemDto[]>> {
    const data = await this.sharingService.listContacts(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('contacts')
  @HttpCode(HttpStatus.CREATED)
  async addContact(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddContactDto,
    @Req() req: Request,
  ): Promise<ApiResponse<ContactItemDto>> {
    const data = await this.sharingService.addContact(
      user,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('contacts/:id')
  async respondContact(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) contactId: string,
    @Body() dto: RespondContactDto,
    @Req() req: Request,
  ): Promise<ApiResponse<ContactItemDto>> {
    const data = await this.sharingService.respondContact(
      user,
      contactId,
      dto.action,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('contacts/:id')
  async removeContact(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) contactId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.sharingService.removeContact(
      user,
      contactId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- OWNERSHIP-BASED SHARE ACL ---

  @Get('my-shares')
  async listMyShares(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ShareAclItemDto[]>> {
    const data = await this.sharingService.listMyShares(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('shared-with-me')
  async listSharedWithMe(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ShareAclItemDto[]>> {
    const data = await this.sharingService.listSharedWithMe(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('acl')
  @HttpCode(HttpStatus.CREATED)
  async createShareAcl(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateShareAclDto,
    @Req() req: Request,
  ): Promise<ApiResponse<ShareAclItemDto>> {
    const data = await this.sharingService.createShareAcl(
      user,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('acl/:id')
  async updateShareAcl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) aclId: string,
    @Body() dto: UpdateShareAclDto,
    @Req() req: Request,
  ): Promise<ApiResponse<ShareAclItemDto>> {
    const data = await this.sharingService.updateShareAcl(
      user,
      aclId,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('acl/:id')
  async deleteShareAcl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) aclId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.sharingService.deleteShareAcl(
      user,
      aclId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- PUBLIC LINKS MANAGEMENT ---

  @Get('public-links')
  async listPublicLinks(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<PublicLinkDto[]>> {
    const data = await this.sharingService.listPublicLinks(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('public-links')
  @HttpCode(HttpStatus.CREATED)
  async createPublicLink(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePublicLinkDto,
    @Req() req: Request,
  ): Promise<ApiResponse<PublicLinkDto>> {
    const data = await this.sharingService.createPublicLink(
      user,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('public-links/:id')
  async deletePublicLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) linkId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.sharingService.deletePublicLink(
      user,
      linkId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- COMMENTS ---

  @Get('comments')
  async listComments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListCommentsQueryDto,
  ): Promise<ApiResponse<FileCommentDto[]>> {
    const data = await this.sharingService.listComments(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('comments')
  @HttpCode(HttpStatus.CREATED)
  async createComment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCommentDto,
    @Req() req: Request,
  ): Promise<ApiResponse<FileCommentDto>> {
    const data = await this.sharingService.createComment(
      user,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('comments/:id')
  async deleteComment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) commentId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.sharingService.deleteComment(
      user,
      commentId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  private extractMeta(req: Request): SharingRequestMeta {
    return extractRequestMeta(req);
  }
}
