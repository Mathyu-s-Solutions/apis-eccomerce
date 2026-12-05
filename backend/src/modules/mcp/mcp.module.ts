import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';

/** Servidor MCP: las mismas APIs, como herramientas para Claude, ChatGPT, Codex y otros agentes. */
@Module({
  controllers: [McpController],
})
export class McpModule {}
