import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ShareDiscoveryPolicy,
  UserRole,
  type ChatMessageDto,
  type ChatRoomDto,
} from '@fmkal/shared';
import { ContactStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type {
  CreateChatRoomDto,
  ListChatMessagesQueryDto,
  SendChatMessageDto,
} from './chat.dto';

const DEFAULT_MESSAGES_LIMIT = 100;
const LAST_MESSAGE_PREVIEW_MAX = 120;

interface RoomWithRelations {
  id: string;
  name: string | null;
  isGroup: boolean;
  createdAt: Date;
  members: Array<{
    user: {
      id: string;
      username: string;
      displayName: string;
    };
  }>;
  messages: Array<{
    content: string;
    createdAt: Date;
  }>;
}

interface MessageWithRelations {
  id: string;
  roomId: string;
  senderId: string;
  content: string;
  attachedFileId: string | null;
  createdAt: Date;
  sender: {
    username: string;
    displayName: string;
  };
  attachedFile: {
    name: string;
  } | null;
}

@Injectable()
export class ChatService {
  constructor(private readonly prisma: PrismaService) {}

  async listRooms(user: AuthenticatedUser): Promise<ChatRoomDto[]> {
    this.assertNotDemo(user);

    const rooms = await this.prisma.chatRoom.findMany({
      where: {
        members: {
          some: { userId: user.sub },
        },
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
              },
            },
          },
          orderBy: { joinedAt: 'asc' },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            content: true,
            createdAt: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return rooms.map((room) => this.toRoomDto(room));
  }

  async createRoom(
    user: AuthenticatedUser,
    dto: CreateChatRoomDto,
  ): Promise<ChatRoomDto> {
    this.assertNotDemo(user);

    const cleanedIdentifiers = Array.from(
      new Set(
        dto.memberIdentifiers
          .map((raw) => raw.trim().replace(/^@+/, '').toLowerCase())
          .filter((val) => val.length > 0),
      ),
    );

    if (cleanedIdentifiers.length === 0) {
      throw new BadRequestException({
        code: 'NO_CHAT_MEMBERS',
        messageKey: 'errors.noChatMembers',
      });
    }

    const targetUsers: Array<{
      id: string;
      username: string;
      displayName: string;
    }> = [];
    const seenIds = new Set<string>([user.sub]);

    for (const identifier of cleanedIdentifiers) {
      const target = await this.resolveDiscoverableChatUser(user, identifier);
      if (!seenIds.has(target.id)) {
        seenIds.add(target.id);
        targetUsers.push(target);
      }
    }

    if (targetUsers.length === 0) {
      throw new BadRequestException({
        code: 'NO_CHAT_MEMBERS',
        messageKey: 'errors.noChatMembers',
      });
    }

    const isGroup = Boolean(dto.isGroup) || targetUsers.length > 1;

    // For 1-on-1 direct chat, return existing room if one already exists
    if (!isGroup && targetUsers.length === 1) {
      const peerId = targetUsers[0].id;
      const existingDirect = await this.prisma.chatRoom.findFirst({
        where: {
          isGroup: false,
          AND: [
            { members: { some: { userId: user.sub } } },
            { members: { some: { userId: peerId } } },
            { members: { every: { userId: { in: [user.sub, peerId] } } } },
          ],
        },
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                },
              },
            },
            orderBy: { joinedAt: 'asc' },
          },
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              content: true,
              createdAt: true,
            },
          },
        },
      });

      if (existingDirect) {
        return this.toRoomDto(existingDirect);
      }
    }

    const memberIds = [user.sub, ...targetUsers.map((u) => u.id)];
    const created = await this.prisma.chatRoom.create({
      data: {
        name: isGroup ? dto.name?.trim() || null : null,
        isGroup,
        createdById: user.sub,
        members: {
          create: memberIds.map((userId) => ({ userId })),
        },
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
              },
            },
          },
          orderBy: { joinedAt: 'asc' },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            content: true,
            createdAt: true,
          },
        },
      },
    });

    return this.toRoomDto(created);
  }

  async listMessages(
    user: AuthenticatedUser,
    roomId: string,
    query: ListChatMessagesQueryDto,
  ): Promise<ChatMessageDto[]> {
    this.assertNotDemo(user);
    await this.assertRoomMember(user.sub, roomId);

    const limit = query.limit ?? DEFAULT_MESSAGES_LIMIT;

    const latestMessages = await this.prisma.chatMessage.findMany({
      where: { roomId },
      include: {
        sender: {
          select: {
            username: true,
            displayName: true,
          },
        },
        attachedFile: {
          select: {
            name: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    latestMessages.reverse();
    return latestMessages.map((msg) => this.toMessageDto(msg));
  }

  async sendMessage(
    user: AuthenticatedUser,
    roomId: string,
    dto: SendChatMessageDto,
  ): Promise<ChatMessageDto> {
    this.assertNotDemo(user);
    await this.assertRoomMember(user.sub, roomId);

    const trimmedContent = dto.content.trim();
    if (!trimmedContent) {
      throw new BadRequestException({
        code: 'EMPTY_MESSAGE',
        messageKey: 'errors.emptyMessage',
      });
    }

    let attachedFileId: string | null = null;
    if (dto.attachedFileId) {
      const ownedFile = await this.prisma.fileItem.findFirst({
        where: {
          id: dto.attachedFileId,
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        select: { id: true },
      });

      if (!ownedFile) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          messageKey: 'errors.fileNotFound',
        });
      }

      attachedFileId = ownedFile.id;
    }

    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: {
          roomId,
          senderId: user.sub,
          content: trimmedContent,
          attachedFileId,
        },
        include: {
          sender: {
            select: {
              username: true,
              displayName: true,
            },
          },
          attachedFile: {
            select: {
              name: true,
            },
          },
        },
      });

      await tx.chatRoom.update({
        where: { id: roomId },
        data: { updatedAt: new Date() },
      });

      return created;
    });

    return this.toMessageDto(message);
  }

  // ==========================================================================
  // SECURITY & PRIVACY HELPERS
  // ==========================================================================

  private assertNotDemo(user: AuthenticatedUser): void {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_CHAT_FORBIDDEN',
        messageKey: 'errors.demoFeatureDisabled',
      });
    }
  }

  private async assertRoomMember(userId: string, roomId: string): Promise<void> {
    const membership = await this.prisma.chatMember.findUnique({
      where: {
        roomId_userId: {
          roomId,
          userId,
        },
      },
      select: { id: true },
    });

    if (!membership) {
      throw new ForbiddenException({
        code: 'CHAT_ROOM_FORBIDDEN',
        messageKey: 'errors.forbidden',
      });
    }
  }

  /**
   * Resolves a target user by exact @username or email without leaking
   * account existence when blocked, DEMO, or disallowed by discoveryPolicy.
   */
  private async resolveDiscoverableChatUser(
    requester: AuthenticatedUser,
    normalizedIdentifier: string,
  ): Promise<{ id: string; username: string; displayName: string }> {
    const notFoundError = () =>
      new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });

    const target = await this.prisma.user.findFirst({
      where: {
        isActive: true,
        OR: [
          { username: { equals: normalizedIdentifier, mode: 'insensitive' } },
          { email: { equals: normalizedIdentifier, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        discoveryPolicy: true,
      },
    });

    if (
      !target ||
      target.id === requester.sub ||
      target.role === UserRole.DEMO
    ) {
      throw notFoundError();
    }

    if (target.discoveryPolicy === ShareDiscoveryPolicy.NOBODY) {
      throw notFoundError();
    }

    // Check Contact relationships in both directions
    const contacts = await this.prisma.contact.findMany({
      where: {
        OR: [
          { ownerId: requester.sub, contactUserId: target.id },
          { ownerId: target.id, contactUserId: requester.sub },
        ],
      },
      select: { status: true },
    });

    if (contacts.some((c) => c.status === ContactStatus.BLOCKED)) {
      throw notFoundError();
    }

    if (target.discoveryPolicy === ShareDiscoveryPolicy.CONTACTS_ONLY) {
      const hasAcceptedContact = contacts.some(
        (c) => c.status === ContactStatus.ACCEPTED,
      );

      if (!hasAcceptedContact) {
        const sharedGroup = await this.prisma.groupMember.findFirst({
          where: {
            userId: requester.sub,
            group: {
              members: {
                some: { userId: target.id },
              },
            },
          },
          select: { id: true },
        });

        if (!sharedGroup) {
          throw notFoundError();
        }
      }
    }

    return {
      id: target.id,
      username: target.username,
      displayName: target.displayName,
    };
  }

  private toRoomDto(room: RoomWithRelations): ChatRoomDto {
    const lastMessage = room.messages[0] ?? null;
    return {
      id: room.id,
      name: room.name,
      isGroup: room.isGroup,
      members: room.members.map((m) => ({
        userId: m.user.id,
        username: m.user.username,
        displayName: m.user.displayName,
      })),
      lastMessagePreview: lastMessage
        ? lastMessage.content.slice(0, LAST_MESSAGE_PREVIEW_MAX)
        : null,
      lastMessageAt: lastMessage ? lastMessage.createdAt.toISOString() : null,
      createdAt: room.createdAt.toISOString(),
    };
  }

  private toMessageDto(msg: MessageWithRelations): ChatMessageDto {
    return {
      id: msg.id,
      roomId: msg.roomId,
      senderId: msg.senderId,
      senderUsername: msg.sender.username,
      senderDisplayName: msg.sender.displayName,
      content: msg.content,
      attachedFileId: msg.attachedFileId,
      attachedFileName: msg.attachedFile?.name ?? null,
      createdAt: msg.createdAt.toISOString(),
    };
  }
}
