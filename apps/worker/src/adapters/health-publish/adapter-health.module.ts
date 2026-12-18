import { Module } from '@nestjs/common';
import { AdaptersModule } from '../adapters.module';
import { BuypinModule } from '../buypin/buypin.module';
import { AdapterHealthPublisher } from './adapter-health.publisher';

// The supplier health the admin panel shows (`adapter:health:<code>`, HEALTH_PUBLISHING_ADAPTERS).
// Fulfillment role only (worker-role-modules.ts): AdaptersModule alone, as the consumers and the
// tests import it, publishes nothing. Redis comes from the worker's global RedisModule.
@Module({
  imports: [AdaptersModule, BuypinModule],
  providers: [AdapterHealthPublisher],
})
export class AdapterHealthModule {}
