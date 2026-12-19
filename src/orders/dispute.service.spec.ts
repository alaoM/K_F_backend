import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DisputeService } from './dispute.service';
import { Dispute, DisputeStatus } from './entities/dispute.entity';
import { DisputeMessage } from './entities/dispute-messages';
import { Order, PaymentMethod } from './entities/order.entity';
import { WalletService } from 'src/wallet/wallet.service';
import { MailserviceService } from 'src/mailservice/mailservice.service';
import { PaymentGatewayFactory } from 'src/payment-gateways/factories/payment-gateway.factory';
import { UserRole } from 'src/users/user-role.enum';
import { OrderStatus } from './orders.enum';

describe('DisputeService', () => {
  let service: DisputeService;

  const disputeRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
    find: jest.fn(),
  };
  const messageRepo = {
    create: jest.fn((v) => v),
    save: jest.fn(),
    findOne: jest.fn(),
  };
  const orderRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
  };
  const walletService = {
    releaseEscrow: jest.fn(),
    reversePendingEscrow: jest.fn(),
  };
  const mailService = {};
  const refundTransaction = jest.fn();
  const gatewayFactory = {
    getGateway: jest.fn(() => ({ refundTransaction })),
  };
  const dataSource = {
    transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DisputeService,
        { provide: getRepositoryToken(Dispute), useValue: disputeRepo },
        { provide: getRepositoryToken(DisputeMessage), useValue: messageRepo },
        { provide: getRepositoryToken(Order), useValue: orderRepo },
        { provide: WalletService, useValue: walletService },
        { provide: MailserviceService, useValue: mailService },
        { provide: PaymentGatewayFactory, useValue: gatewayFactory },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get<DisputeService>(DisputeService);
  });

  it('rejects dispute messages from users who are neither buyer, seller, nor admin', async () => {
    disputeRepo.findOne.mockResolvedValue({
      id: 'd1',
      status: DisputeStatus.OPEN,
      buyer: { id: 'buyer-1' },
      order: { items: [{ seller: { user: { id: 'seller-1' } } }] },
    });

    await expect(
      service.addMessage('d1', 'stranger-99', { message: 'hello' }, UserRole.BUYER),
    ).rejects.toThrow(ForbiddenException);
  });

  it('reverses seller pending escrow and triggers gateway refund on refund resolution', async () => {
    const mockDispute = {
      id: 'd1',
      status: DisputeStatus.ESCALATED,
      buyer: { id: 'buyer-1' },
      order: {
        id: 'order-1',
        totalAmount: 10000,
        paymentReference: 'ref-abc',
        paymentMethod: PaymentMethod.PAYSTACK,
        status: OrderStatus.DISPUTED,
        paymentStatus: 'escrow_held',
        items: [
          {
            priceAtPurchase: 10000,
            quantity: 1,
            commissionRate: 0.05,
            seller: { id: 'seller-profile-1', user: { id: 'seller-user-1' } },
          },
        ],
      },
    };

    const txDisputeRepo = {
      findOne: jest.fn().mockResolvedValue(mockDispute),
      save: jest.fn((d) => Promise.resolve(d)),
    };
    const txOrderRepo = { save: jest.fn((o) => Promise.resolve(o)) };
    dataSource.transaction.mockImplementation(async (cb) =>
      cb({
        getRepository: (entity: any) =>
          entity === Dispute ? txDisputeRepo : txOrderRepo,
      }),
    );
    refundTransaction.mockResolvedValue({ success: true, reference: 'RF_1' });

    const res = await service.resolve('d1', { action: 'refund', note: 'Item damaged' });

    expect(walletService.reversePendingEscrow).toHaveBeenCalledWith(
      'seller-profile-1',
      9500,
      'order-1',
      expect.anything(),
    );
    expect(res.status).toBe(DisputeStatus.RESOLVED_REFUNDED);
    expect(res.order.status).toBe(OrderStatus.REFUNDED);
    expect(res.order.paymentStatus).toBe('refunded');
    expect(refundTransaction).toHaveBeenCalledWith('ref-abc', 10000);
  });
});
