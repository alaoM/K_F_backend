import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Dispute, DisputePriority, DisputeStatus } from "./entities/dispute.entity";
import { DataSource, Repository } from "typeorm";
import { DisputeMessage } from "./entities/dispute-messages";
import { Order, PaymentMethod } from "./entities/order.entity";
import { WalletService } from "src/wallet/wallet.service";
import { MailserviceService } from "src/mailservice/mailservice.service";
import { AddDisputeMessageDto, InitiateDisputeDto, ResolveDisputeDto } from "./dto/dispute.dto";
import { OrderStatus } from "./orders.enum";
import { User } from "src/users/entities/user.entity";
import { UserRole } from "src/users/user-role.enum";
import { PaymentGatewayFactory } from "src/payment-gateways/factories/payment-gateway.factory";
import { NotificationsService } from "src/notifications/notifications.service";
import { NotificationType } from "src/notifications/entities/notification.entity";

@Injectable()
export class DisputeService {
  private readonly logger = new Logger(DisputeService.name);

  constructor(
    @InjectRepository(Dispute) private disputeRepo: Repository<Dispute>,
    @InjectRepository(DisputeMessage) private messageRepo: Repository<DisputeMessage>,
    @InjectRepository(Order) private orderRepo: Repository<Order>,
    private walletService: WalletService,
    private mailService: MailserviceService,
    private gatewayFactory: PaymentGatewayFactory,
    private dataSource: DataSource,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) { }

  // 1. INITIATE (Buyer)
  async initiate(orderId: string, userId: string, dto: InitiateDisputeDto) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, buyer: { id: userId } },
      relations: ['items', 'items.seller', 'items.seller.user']
    });

    if (!order) throw new NotFoundException('Order not found');
    if (order.paymentStatus !== 'escrow_held') throw new BadRequestException('Only orders in escrow can be disputed');

    const existingDispute = await this.disputeRepo.findOne({
      where: { order: { id: orderId } }
    });
    if (existingDispute) {
      throw new BadRequestException('A dispute already exists for this order');
    }

    order.status = OrderStatus.DISPUTED;
    await this.orderRepo.save(order);

    const normalizedPriority = String(dto.priority || 'medium').toLowerCase();
    const validPriority = Object.values(DisputePriority).includes(normalizedPriority as DisputePriority)
      ? (normalizedPriority as DisputePriority)
      : DisputePriority.MEDIUM;

    // Use Instance creation to satisfy TypeScript Overloads
    const dispute = new Dispute();
    dispute.order = order;
    dispute.buyer = { id: userId } as User;
    dispute.reason = dto.reason;
    dispute.priority = validPriority;
    dispute.status = DisputeStatus.OPEN;

    const savedDispute = await this.disputeRepo.save(dispute);

    // Create the first message
    await this.addMessage(savedDispute.id, userId, {
      message: dto.message,
      attachments: dto.attachments
    }, UserRole.BUYER);

    const notifiedSellers = new Set<string>();
    for (const item of order.items || []) {
      const sellerUserId = item.seller?.user?.id;
      if (sellerUserId && !notifiedSellers.has(sellerUserId)) {
        notifiedSellers.add(sellerUserId);
        this.notificationsService?.create(
          sellerUserId,
          'New Order Dispute Opened',
          `A buyer opened a dispute on Order #${order.id.slice(0, 8)}: ${dto.reason}`,
          NotificationType.DISPUTE,
          '/dashboard/seller/disputes',
        ).catch(() => {});
      }
    }
    this.notificationsService?.notifyAdmins(
      'New Dispute Submitted',
      `Dispute #${savedDispute.id.slice(0, 8)} opened for Order #${order.id.slice(0, 8)}: ${dto.reason}`,
      NotificationType.DISPUTE,
      '/dashboard/admin/disputes',
    ).catch(() => {});

    return this.findOne(savedDispute.id, UserRole.BUYER, userId);
  }

  // 2. ADD MESSAGE
  async addMessage(disputeId: string, userId: string, dto: AddDisputeMessageDto, role?: string) {
    const dispute = await this.disputeRepo.findOne({
        where: { id: disputeId },
        relations: ['buyer', 'order', 'order.items', 'order.items.seller', 'order.items.seller.user']
    });
    if (!dispute) throw new NotFoundException('Dispute not found');

    const isAdmin = role === UserRole.ADMIN;
    const isBuyer = dispute.buyer?.id === userId;
    const isSeller = dispute.order?.items?.some(
      item => item.seller?.user?.id === userId
    );
    if (!isAdmin && !isBuyer && !isSeller) {
        throw new ForbiddenException('You are not part of this dispute');
    }

    if ([DisputeStatus.CLOSED, DisputeStatus.RESOLVED_REFUNDED, DisputeStatus.RESOLVED_RELEASED].includes(dispute.status)) {
        throw new BadRequestException('This dispute is already closed');
    }

    const message = this.messageRepo.create({
      dispute: { id: disputeId },
      sender: { id: userId } as any,
      message: dto.message,
      attachments: dto.attachments
    });

    const savedMessage = await this.messageRepo.save(message);
    const fullMessage = await this.messageRepo.findOne({
      where: { id: savedMessage.id },
      relations: ['sender']
    });

    dispute.status = DisputeStatus.AWAITING_RESPONSE;
    await this.disputeRepo.save(dispute);

    return {
      ...fullMessage,
      sender: this.sanitizeUser(fullMessage.sender)
    };
  }

  // 3. ESCALATE
  async escalate(disputeId: string, userId: string) {
    const dispute = await this.disputeRepo.findOne({ where: { id: disputeId }, relations: ['buyer']  });
    if (!dispute) throw new NotFoundException('Dispute not found');

    if (dispute.buyer?.id !== userId) {
        throw new ForbiddenException('Only the buyer can escalate this dispute');
    }

    if (dispute.status === DisputeStatus.ESCALATED) {
        throw new BadRequestException('Dispute is already escalated');
    }


    dispute.status = DisputeStatus.ESCALATED;
    const saved = await this.disputeRepo.save(dispute);

    this.notificationsService?.notifyAdmins(
      'Dispute Escalated by Buyer',
      `Dispute #${saved.id.slice(0, 8)} requires immediate administrative mediation.`,
      NotificationType.DISPUTE,
      '/dashboard/admin/disputes',
    ).catch(() => {});

    return saved;
  }

  // 4. ADMIN RESOLVE
  async resolve(disputeId: string, dto: ResolveDisputeDto) {
    const resolved = await this.dataSource.transaction(async (manager) => {
      const disputeRepo = manager.getRepository(Dispute);
      const orderRepo = manager.getRepository(Order);

      const dispute = await disputeRepo.findOne({
        where: { id: disputeId },
        relations: ['order', 'order.items', 'order.items.seller', 'order.items.seller.user', 'buyer']
      });

      if (!dispute) throw new NotFoundException('Dispute not found');

      if ([DisputeStatus.CLOSED, DisputeStatus.RESOLVED_REFUNDED, DisputeStatus.RESOLVED_RELEASED].includes(dispute.status)) {
        throw new BadRequestException('This dispute has already been resolved');
      }

      if (dto.action === 'release') {
        for (const item of dispute.order.items) {
          const itemTotal = Number(item.priceAtPurchase) * item.quantity;
          const rate = item.commissionRate != null
            ? Number(item.commissionRate)
            : 0.05;
          const sellerNet = itemTotal * (1 - rate);
          await this.walletService.releaseEscrow(item.seller.id, sellerNet, dispute.order.id, manager);
        }
        dispute.status = DisputeStatus.RESOLVED_RELEASED;
        dispute.order.status = OrderStatus.DELIVERED;
        dispute.order.paymentStatus = 'released';
      } else {
        // Deduct pending escrow funds from each seller's wallet
        for (const item of dispute.order.items) {
          const itemTotal = Number(item.priceAtPurchase) * item.quantity;
          const rate = item.commissionRate != null
            ? Number(item.commissionRate)
            : 0.05;
          const sellerNet = itemTotal * (1 - rate);
          if (item.seller?.id) {
            await this.walletService.reversePendingEscrow(item.seller.id, sellerNet, dispute.order.id, manager);
          }
        }
        dispute.status = DisputeStatus.RESOLVED_REFUNDED;
        dispute.order.status = OrderStatus.REFUNDED;
        dispute.order.paymentStatus = 'refunded';
      }

      dispute.adminResolutionNote = dto.note;
      await orderRepo.save(dispute.order);
      return await disputeRepo.save(dispute);
    });

    // Attempt payment gateway refund outside DB transaction so external latency doesn't lock tables
    if (dto.action === 'refund' && resolved.order?.paymentReference) {
      try {
        const gateway = this.gatewayFactory.getGateway(
          resolved.order.paymentMethod ?? PaymentMethod.PAYSTACK,
        );
        if (gateway.refundTransaction) {
          const refundRes = await gateway.refundTransaction(
            resolved.order.paymentReference,
            Number(resolved.order.totalAmount),
          );
          if (!refundRes.success) {
            this.logger.warn(
              `Gateway refund returned non-success for order ${resolved.order.id}: ${refundRes.message}`,
            );
          }
        }
      } catch (err: any) {
        this.logger.error(
          `Gateway refund attempt failed for order ${resolved.order.id}: ${err?.message}`,
        );
      }
    }

    const outcomeLabel = dto.action === 'release' ? 'Funds Released to Seller' : 'Buyer Refund Approved';
    if (resolved.buyer?.id) {
      this.notificationsService?.create(
        resolved.buyer.id,
        `Dispute Resolved: ${outcomeLabel}`,
        `Dispute #${resolved.id.slice(0, 8)} has been resolved (${outcomeLabel}). Note: ${dto.note}`,
        NotificationType.DISPUTE,
        '/account?tab=tickets',
      ).catch(() => {});
    }
    const notifiedSellers = new Set<string>();
    for (const item of resolved.order?.items || []) {
      const sellerUserId = item.seller?.user?.id;
      if (sellerUserId && !notifiedSellers.has(sellerUserId)) {
        notifiedSellers.add(sellerUserId);
        this.notificationsService?.create(
          sellerUserId,
          `Dispute Resolved: ${outcomeLabel}`,
          `Dispute #${resolved.id.slice(0, 8)} has been resolved (${outcomeLabel}).`,
          NotificationType.DISPUTE,
          '/dashboard/seller/disputes',
        ).catch(() => {});
      }
    }

    return resolved;
  }

  // 5. FETCHING
  async findMyDisputes(userId: string, role: string) {
    const disputes = await this.disputeRepo.find({
      where: role === UserRole.ADMIN
        ? {}
        : role === UserRole.SELLER
          ? { order: { items: { seller: { user: { id: userId } } } } }
          : { buyer: { id: userId } },
      relations: [
        'order',
        'order.items',
        'order.items.seller',
        'buyer',
        'messages',
        'messages.sender',
      ],
      order: { createdAt: 'DESC' }
    });

    return disputes.map(dispute => this.sanitizeDispute(dispute));
  }

  async findOne(id: string, role: string, userId: string) {
    const dispute = await this.disputeRepo.findOne({
      where: { id },
      relations: [
        'buyer',
        'messages',
        'messages.sender',
        'order',
        'order.items',
        'order.items.product',
        'order.items.seller',
        'order.items.seller.user',
      ]
    });
    if (!dispute) throw new NotFoundException('Dispute not found');

    const isBuyer = dispute.buyer?.id === userId;
    const isSeller = dispute.order?.items?.some(
      item => item.seller?.user?.id === userId
    );

    if (role !== UserRole.ADMIN && !isBuyer && !isSeller) {
      throw new ForbiddenException('Access denied');
    }
    return this.sanitizeDispute(dispute);
  }

  /* ================= HELPERS ================= */

  private sanitizeDispute(dispute: Dispute) {
    if (!dispute) return null;

    return {
      ...dispute,
      buyer: this.sanitizeUser(dispute.buyer),
      order: {
        ...dispute.order,
        items: dispute.order?.items?.map(item => ({
          ...item,
          seller: this.sanitizeSeller(item.seller)
        }))
      },
      messages: dispute.messages?.map(msg => ({
        ...msg,
        sender: this.sanitizeUser(msg.sender)
      }))
    };
  }

  private sanitizeUser(user: any) {
    if (!user) return null;
    const {
      password, hashedRefreshToken, twoFactorSecret,
      passwordResetToken, passwordResetExpires,
      verificationToken, verificationExpires,
      deletedAt, deletedBy, restoredBy, deleteReason, rejectionReason,
      lifetimeSalesVolume, isTwoFactorEnabled, isOnboarded, 
      ...safeUser
    } = user;
    return safeUser;
  }

  private sanitizeSeller(seller: any) {
    if (!seller) return null;
    const {
      user, products,
      ...safeSeller
    } = seller;
    if (user) {
      safeSeller.user = this.sanitizeUser(user);
    }
    return safeSeller;
  }
}