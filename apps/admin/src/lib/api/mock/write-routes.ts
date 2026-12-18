// Every write route of the dev mock, in one list for the transport. Owned in turn by S7b (users,
// payments, cards), S8b (catalog), S9b (admins), 9B-3 (the key void), the broadcasts and the
// banners: each adds its module here.
import type { MockRoute } from './router';
import { bannerWriteRoutes } from './banners-mock';
import { adminWriteRoutes } from './write-admins';
import { broadcastWriteRoutes } from './write-broadcasts';
import { catalogWriteRoutes } from './write-catalog';
import { catalogMarkupWriteRoutes } from './write-catalog-markup';
import { fxWriteRoutes } from './write-fx';
import { mediaWriteRoutes } from './write-media';
import { writeKeyRoutes } from './write-keys';
import { paymentWriteRoutes } from './write-payments';
import { userWriteRoutes } from './write-users';

export const writeRoutes: readonly MockRoute[] = [
  ...userWriteRoutes,
  ...paymentWriteRoutes,
  ...catalogWriteRoutes,
  ...catalogMarkupWriteRoutes,
  ...mediaWriteRoutes,
  ...fxWriteRoutes,
  ...adminWriteRoutes,
  ...broadcastWriteRoutes,
  ...bannerWriteRoutes,
  ...writeKeyRoutes,
];
