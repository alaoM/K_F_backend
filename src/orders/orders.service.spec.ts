import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { OrdersService } from './orders.service';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { User } from 'src/users/entities/user.entity';
import { Dispute } from './entities/dispute.entity';
import { Product } from 'src/products/entities/product.entity';
import { ProductVariant } from 'src/products/entities/product-variant.entity';
import { PaymentGatewayFactory } from 'src/payment-gateways/factories/payment-gateway.factory';
import { MailserviceService } from 'src/mailservice/mailservice.service';
import { SystemSettingsService } from 'src/system-settings/system-settings.service';
import { SellerService } from 'src/seller/seller.service';
import { WalletService } from 'src/wallet/wallet.service';
import { OrderStatus } from './orders.enum';

describe('OrdersService', () => {
  let service: OrdersService;
  const dataSource = {
    transaction: jest.fn(),
    createQueryRunner: jest.fn(),
    getRepository: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        { provide: getRepositoryToken(Order), useValue: {} },
        { provide: getRepositoryToken(OrderItem), useValue: {} },
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: getRepositoryToken(Dispute), useValue: {} },
        { provide: PaymentGatewayFactory, useValue: {} },
        { provide: MailserviceService, useValue: {} },
        { provide: SystemSettingsService, useValue: {} },
        { provide: SellerService, useValue: {} },
        { provide: DataSource, useValue: dataSource },
        { provide: WalletService, useValue: {} },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
  });

  it('cancels an unpaid order and restores both product and variant stock', async () => {
    const order = {
      id: 'ord-1',
      status: OrderStatus.PENDING,
      paymentStatus: 'unpaid',
      items: [
        {
          quantity: 2,
          product: { id: 'prod-1' },
          variantSnapshotSku: 'SKU-RED-M',
        },
      ],
    };

    const orderRepo = {
      findOne: jest.fn().mockResolvedValue(order),
      save: jest.fn((o) => Promise.resolve(o)),
    };
    const productRepo = { increment: jest.fn() };
    const variantRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'var-1' }),
      increment: jest.fn(),
    };

    dataSource.transaction.mockImplementation(async (cb) =>
      cb({
        getRepository: (entity: any) => {
          if (entity === Order) return orderRepo;
          if (entity === Product) return productRepo;
          if (entity === ProductVariant) return variantRepo;
          return {};
        },
      }),
    );

    const saved = await service.cancelUnpaidOrder('ord-1', 'buyer-1');

    expect(productRepo.increment).toHaveBeenCalledWith({ id: 'prod-1' }, 'stock', 2);
    expect(variantRepo.increment).toHaveBeenCalledWith({ id: 'var-1' }, 'stock', 2);
    expect(saved.status).toBe(OrderStatus.CANCELLED);
  });

  it('refuses cancelling an already paid order', async () => {
    const orderRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'ord-2',
        status: OrderStatus.PAID,
        paymentStatus: 'escrow_held',
        items: [],
      }),
    };
    dataSource.transaction.mockImplementation(async (cb) =>
      cb({ getRepository: () => orderRepo }),
    );

    await expect(service.cancelUnpaidOrder('ord-2', 'buyer-1')).rejects.toThrow(
      BadRequestException,
    );
  });
});
