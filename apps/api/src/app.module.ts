import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { RedisSecurityModule } from './common/redis-security.module';
import { RedisSecurityService } from './common/redis-security.service';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { SecurityModule } from './modules/security/security.module';
import { StorageModule } from './modules/storage/storage.module';
import { FilesModule } from './modules/files/files.module';
import { VersionsModule } from './modules/versions/versions.module';
import { TrashModule } from './modules/trash/trash.module';
import { SharingModule } from './modules/sharing/sharing.module';
import { AdminModule } from './modules/admin/admin.module';
import { DemoModule } from './modules/demo/demo.module';
import { MediaModule } from './modules/media/media.module';
import { PhotosModule } from './modules/photos/photos.module';
import { VideoModule } from './modules/video/video.module';
import { MusicModule } from './modules/music/music.module';
import { EbooksModule } from './modules/ebooks/ebooks.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { NotesModule } from './modules/notes/notes.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { BookmarksModule } from './modules/bookmarks/bookmarks.module';
import { ClipboardModule } from './modules/clipboard/clipboard.module';
import { ChatModule } from './modules/chat/chat.module';
import { VaultModule } from './modules/vault/vault.module';
import { SystemModule } from './modules/system/system.module';
import { DevicesModule } from './modules/devices/devices.module';
import { BillingModule } from './modules/billing/billing.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../../.env', '.env'],
    }),
    RedisSecurityModule,
    ThrottlerModule.forRootAsync({
      inject: [RedisSecurityService],
      useFactory: (storage: RedisSecurityService) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: 60_000,
            limit: 120,
          },
        ],
      }),
    }),
    PrismaModule,
    HealthModule,
    AuthModule,
    SecurityModule,
    StorageModule,
    FilesModule,
    VersionsModule,
    TrashModule,
    SharingModule,
    AdminModule,
    DemoModule,
    MediaModule,
    PhotosModule,
    VideoModule,
    MusicModule,
    EbooksModule,
    DocumentsModule,
    NotesModule,
    CalendarModule,
    TasksModule,
    BookmarksModule,
    ClipboardModule,
    ChatModule,
    VaultModule,
    SystemModule,
    DevicesModule,
    BillingModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
