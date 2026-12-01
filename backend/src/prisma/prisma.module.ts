import { Global, Module } from '@nestjs/common';
import { DeferredWrites } from './deferred-writes';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [PrismaService, DeferredWrites],
  exports: [PrismaService, DeferredWrites],
})
export class PrismaModule {}
