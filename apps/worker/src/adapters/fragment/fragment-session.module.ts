import { Module } from '@nestjs/common';
import { WORKER_CONFIG } from '../../config/config.module';
import { AdaptersModule } from '../adapters.module';
import { FRAGMENT_PAGE_SCRIPT, buildFragmentProbe } from './fragment-factories';
import { FragmentKeepaliveProcessor } from './fragment-keepalive.processor';
import { FragmentKeepaliveScheduler } from './fragment-keepalive.scheduler';
import { FRAGMENT_PROBE, FragmentKeepaliveService } from './fragment-keepalive.service';
import { FragmentNotifier } from './fragment-notifier';
import { FragmentPageScript } from './fragment-probe';
import { FragmentSessionStore } from './fragment-session.store';

// The Fragment keep-alive (phase 5 S7): scheduler + consumer and its probe. The session itself —
// the encrypted store and its key, the repository and the health — is AdaptersModule's (S8), so
// the keep-alive and the real Fragment adapter share one store (and one jar refresh path), and the
// keep-alive can drop the router's cached health on a change.
@Module({
  imports: [AdaptersModule],
  providers: [
    { provide: FRAGMENT_PAGE_SCRIPT, useFactory: () => new FragmentPageScript() },
    {
      provide: FRAGMENT_PROBE,
      inject: [WORKER_CONFIG, FragmentSessionStore, FRAGMENT_PAGE_SCRIPT],
      useFactory: buildFragmentProbe,
    },
    FragmentNotifier,
    FragmentKeepaliveService,
    FragmentKeepaliveScheduler,
    FragmentKeepaliveProcessor,
  ],
  exports: [FragmentKeepaliveService, FRAGMENT_PAGE_SCRIPT],
})
export class FragmentSessionModule {}
