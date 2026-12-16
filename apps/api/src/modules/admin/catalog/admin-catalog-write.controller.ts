import { Body, HttpCode, Ip, Param, Patch, Post } from '@nestjs/common';
import type { AdminPermission, AdminProductMarkupResponse } from '@repo/shared';
import type { AdminActor } from '../../../common/admin/audit-actor';
import { IdempotencyKey } from '../../payments/idempotency-key.decorator';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { RequestReceivedAt } from '../../../common/http/request-received';
import { adminResourceId } from '../read/admin-read-view';
import type { AdminAuditRow } from '../write/admin-write.repository';
import { AdminWriteRunner } from '../write/admin-write.runner';
import { AdminCatalogMarkupService } from './admin-catalog-markup.service';
import { markupBound } from './admin-catalog-markup.step-up';
import {
  AdminCategoryUpdateBodyDto,
  AdminProductMarkupBodyDto,
  AdminProductReorderBodyDto,
  AdminProductUpdateBodyDto,
  AdminRouteUpdateBodyDto,
  AdminSkuCreateBodyDto,
  AdminSkuUpdateBodyDto,
} from './admin-catalog-write.dto';
import { skuBoundAsked, skuCreateBound } from './admin-catalog-sku-step-up';
import { AdminCatalogWriteReplays } from './admin-catalog-write.replays';
import type { CatalogResults } from './admin-catalog-write.results';
import { AdminCatalogWriteService } from './admin-catalog-write.service';

interface Call {
  readonly principal: AdminPrincipal;
  readonly ip: string;
  readonly receivedAtMs: number;
  readonly key: string;
  readonly targetId: string;
  readonly body: object;
  readonly permission: AdminPermission;
}

/** The reorder has no single target: its audit row is `Catalog/products`. */
const REORDER_TARGET = 'products';

// The catalog writes (docs/04 «Katalog», D-63 (8)): OWNER only (matrix `catalog.*`), each on
// AdminWriteRunner (Idempotency-Key replay before any check) and one service transaction. No
// step-up code (docs/04 matrix: «Katalog yozuvi — kod yo‘q»), except a SKU price change (K15 A-3) and the bulk markup. Two path roots and `skus` /
// `routes`, so the class sits on the admin segment itself, like the catalog reads.
@AdminController('')
export class AdminCatalogWriteController {
  constructor(
    private readonly runner: AdminWriteRunner,
    private readonly replays: AdminCatalogWriteReplays,
    private readonly catalog: AdminCatalogWriteService,
    private readonly markups: AdminCatalogMarkupService,
  ) {}

  @AdminAction('catalog.categoryUpdate')
  @Patch('categories/:id')
  updateCategory(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminCategoryUpdateBodyDto,
  ): Promise<CatalogResults['category']> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'catalog.categoryUpdate' },
      (row) => this.replays.category(row),
      (actor) => this.catalog.updateCategory(actor, targetId, body),
    );
  }

  @AdminAction('catalog.productUpdate')
  @Patch('products/:id')
  updateProduct(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminProductUpdateBodyDto,
  ): Promise<CatalogResults['product']> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'catalog.productUpdate' },
      (row) => this.replays.product(row),
      (actor) => this.catalog.updateProduct(actor, targetId, body),
    );
  }

  @AdminAction('catalog.productReorder')
  @Post('products/reorder')
  @HttpCode(200)
  reorder(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminProductReorderBodyDto,
  ): Promise<CatalogResults['reorder']> {
    return this.run(
      {
        ...{ principal, ip, receivedAtMs, key, body },
        targetId: REORDER_TARGET,
        permission: 'catalog.productReorder',
      },
      (row) => this.replays.reorder(row, body.productIds),
      (actor) => this.catalog.reorder(actor, body.productIds),
    );
  }

  /** One markup for every formula package; the code binds the product, the markup and the packages. */
  @AdminAction('catalog.productMarkup')
  @Post('products/:id/markup')
  @HttpCode(200)
  applyMarkup(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminProductMarkupBodyDto,
  ): Promise<AdminProductMarkupResponse> {
    const targetId = adminResourceId(id);
    return this.runner.run(
      {
        ...{
          principal,
          ip,
          receivedAtMs,
          key,
          targetId,
          body,
          permission: 'catalog.productMarkup',
        },
        otp: body.otp,
        confirmation: () => ({ action: 'catalog.productMarkup', targetId, ...markupBound(body) }),
        replay: (row) => this.replays.markup(row),
      },
      (actor) => this.markups.apply(actor, targetId, body),
    );
  }

  @AdminAction('catalog.skuCreate')
  @Post('products/:id/skus')
  @HttpCode(200)
  createSku(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminSkuCreateBodyDto,
  ): Promise<CatalogResults['sku']> {
    const targetId = adminResourceId(id);
    // K15 A-3 + SA M-2: every new package needs the code, bound to every create field.
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, targetId, body, permission: 'catalog.skuCreate' },
        otp: body.otp,
        confirmation: () => ({ action: 'catalog.skuCreate', targetId, ...skuCreateBound(body) }),
        replay: (row) => this.replays.skuCreate(row),
      },
      (actor) => this.catalog.createSku(actor, targetId, body),
    );
  }

  @AdminAction('catalog.skuUpdate')
  @Patch('skus/:id')
  updateSku(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminSkuUpdateBodyDto,
  ): Promise<CatalogResults['sku']> {
    const targetId = adminResourceId(id);
    // K15 A-3, D-109: a price change, or a new size or supplier SKU of a package that has a fixed
    // price or a supplier SKU, needs the code, bound to those fields as this PATCH sends them.
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, targetId, body, permission: 'catalog.skuUpdate' },
        otp: body.otp,
        confirmation: () => ({ action: 'catalog.skuUpdate', targetId, ...skuBoundAsked(body) }),
        replay: (row) => this.replays.skuUpdate(row),
      },
      (actor) => this.catalog.updateSku(actor, targetId, body),
    );
  }

  @AdminAction('catalog.routeUpdate')
  @Patch('routes/:id')
  updateRoute(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminRouteUpdateBodyDto,
  ): Promise<CatalogResults['route']> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'catalog.routeUpdate' },
      (row) => this.replays.route(row),
      (actor) => this.catalog.updateRoute(actor, targetId, body),
    );
  }

  private run<T>(
    call: Call,
    replay: (row: AdminAuditRow) => Promise<T>,
    work: (actor: AdminActor) => Promise<T>,
  ): Promise<T> {
    return this.runner.run({ ...call, replay }, work);
  }
}
