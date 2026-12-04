import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { ApiResponse, ChatMessageDto, ChatRoomDto } from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CreateChatRoomDto,
  ListChatMessagesQueryDto,
  SendChatMessageDto,
} from './chat.dto';
import { ChatService } from './chat.service';

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get('rooms')
  async listRooms(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ChatRoomDto[]>> {
    const data = await this.chatService.listRooms(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('rooms')
  async createRoom(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateChatRoomDto,
  ): Promise<ApiResponse<ChatRoomDto>> {
    const data = await this.chatService.createRoom(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('rooms/:roomId/messages')
  async listMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @Query() query: ListChatMessagesQueryDto,
  ): Promise<ApiResponse<ChatMessageDto[]>> {
    const data = await this.chatService.listMessages(user, roomId, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('rooms/:roomId/messages')
  async sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @Body() dto: SendChatMessageDto,
  ): Promise<ApiResponse<ChatMessageDto>> {
    const data = await this.chatService.sendMessage(user, roomId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
