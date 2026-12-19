import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { WalletService } from './wallet.service';
import { Wallet } from './entities/wallet.entity';
import { Transaction } from './entities/transaction.entity';
import { Withdrawal, WithdrawalStatus } from './entities/withdrawal.entity';
import { PaymentGatewayFactory } from 'src/payment-gateways/factories/payment-gateway.factory';
import { SellerService } from 'src/seller/seller.service';
import { PaymentMethod } from 'src/orders/entities/order.entity';

describe('WalletService', () => {
  let service: WalletService;

  const walletRepo = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    decrement: jest.fn(),
    increment: jest.fn(),
  };
  const txRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
    create: jest.fn(),
  };
  const withdrawalRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
    find: jest.fn(),
  };
  const gateway = {
    createTransfer: jest.fn(),
  };
  const gatewayFactory = {
    getGateway: jest.fn(() => gateway),
  };
  const sellerService = {
    getMyStore: jest.fn(),
  };
  const dataSource = {
    createQueryRunner: jest.fn(),
    getRepository: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        { provide: getRepositoryToken(Wallet), useValue: walletRepo },
        { provide: getRepositoryToken(Transaction), useValue: txRepo },
        { provide: getRepositoryToken(Withdrawal), useValue: withdrawalRepo },
        { provide: PaymentGatewayFactory, useValue: gatewayFactory },
        { provide: SellerService, useValue: sellerService },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
  });

  it('updates only the specific seller transaction on releaseEscrow', async () => {
    walletRepo.findOne.mockResolvedValue({ id: 'w1', pendingBalance: 5000, availableBalance: 0 });
    txRepo.findOne.mockResolvedValue({ id: 't1', status: 'pending' });

    await service.releaseEscrow('seller-A', 2000, 'order-1');

    expect(walletRepo.decrement).toHaveBeenCalledWith({ id: 'w1' }, 'pendingBalance', 2000);
    expect(walletRepo.increment).toHaveBeenCalledWith({ id: 'w1' }, 'availableBalance', 2000);
    expect(txRepo.findOne).toHaveBeenCalledWith({
      where: { reference: 'order-1', seller: { id: 'seller-A' } },
    });
    expect(txRepo.save).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', status: 'completed' }));
  });

  it('deducts pendingBalance and marks transaction refunded on reversePendingEscrow', async () => {
    walletRepo.findOne.mockResolvedValue({ id: 'w1', pendingBalance: 3000, availableBalance: 0 });
    txRepo.findOne.mockResolvedValue({ id: 't1', status: 'pending' });

    await service.reversePendingEscrow('seller-A', 3000, 'order-1');

    expect(walletRepo.decrement).toHaveBeenCalledWith({ id: 'w1' }, 'pendingBalance', 3000);
    expect(txRepo.save).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', status: 'refunded' }));
  });

  it('persists Paystack transfer_code on processWithdrawal', async () => {
    withdrawalRepo.findOne.mockResolvedValue({
      id: 'wd-12345678',
      amount: 10000,
      status: WithdrawalStatus.PENDING,
      paymentMethod: PaymentMethod.PAYSTACK,
      seller: { id: 's1', user: { id: 'u1' } },
      bankAccount: { bankName: 'GTBank', paystackRecipientCode: 'RCP_123' },
    });
    gateway.createTransfer.mockResolvedValue({
      success: true,
      transfer_code: 'TRF_999',
    });

    const result = await service.processWithdrawal('wd-12345678');

    expect(result).toEqual({ success: true, transferCode: 'TRF_999' });
    expect(withdrawalRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: WithdrawalStatus.PROCESSED,
        gatewayTransferCode: 'TRF_999',
      }),
    );
  });
});
