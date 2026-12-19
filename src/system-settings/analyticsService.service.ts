import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Order } from "src/orders/entities/order.entity";
import { OrderItem } from "src/orders/entities/order-item.entity";
import { Product } from "src/products/entities/product.entity";
import { ActivityType, UserActivity } from "src/tracking/entities/user-activity.entity";
import { User } from "src/users/entities/user.entity";
import { Withdrawal } from "src/wallet/entities/withdrawal.entity";
import { Repository } from "typeorm";

function calcPercentChange(current: number, previous: number): number | null {
    if (previous <= 0) {
        return current > 0 ? 100 : 0;
    }
    return Number((((current - previous) / previous) * 100).toFixed(1));
}

@Injectable()
export class AnalyticsService {
    constructor(
        @InjectRepository(Order) private orderRepo: Repository<Order>,
        @InjectRepository(OrderItem) private orderItemRepo: Repository<OrderItem>,
        @InjectRepository(User) private userRepo: Repository<User>,
        @InjectRepository(Product) private productRepo: Repository<Product>,
        @InjectRepository(Withdrawal) private withdrawalRepo: Repository<Withdrawal>,
        @InjectRepository(UserActivity) private activityRepo: Repository<UserActivity>,
    ) { }

    async getPlatformStats(days = 30) {
        const now = new Date();
        const startDate = new Date(now);
        startDate.setDate(startDate.getDate() - days);

        const prevStartDate = new Date(startDate);
        prevStartDate.setDate(prevStartDate.getDate() - days);

        const paidStatuses = ['escrow_held', 'released'];

        // 1. All-time GMV & Revenue
        const orderStats = await this.orderRepo
            .createQueryBuilder('order')
            .select('SUM(order.totalAmount)', 'gmv')
            .addSelect('SUM(order.platformFee)', 'revenue')
            .addSelect('COUNT(order.id)', 'count')
            .where('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
            .getRawOne();

        // 2. Current vs Previous Period Comparison
        const [currentPeriod, previousPeriod] = await Promise.all([
            this.orderRepo
                .createQueryBuilder('order')
                .select('SUM(order.totalAmount)', 'gmv')
                .addSelect('SUM(order.platformFee)', 'revenue')
                .addSelect('COUNT(order.id)', 'count')
                .where('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                .andWhere('order.createdAt >= :startDate', { startDate })
                .getRawOne(),
            this.orderRepo
                .createQueryBuilder('order')
                .select('SUM(order.totalAmount)', 'gmv')
                .addSelect('SUM(order.platformFee)', 'revenue')
                .addSelect('COUNT(order.id)', 'count')
                .where('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                .andWhere('order.createdAt >= :prevStartDate', { prevStartDate })
                .andWhere('order.createdAt < :startDate', { startDate })
                .getRawOne(),
        ]);

        // 3. Sales Over Time for Charts
        const salesOverTime = await this.orderRepo
            .createQueryBuilder('order')
            .select("DATE_FORMAT(order.createdAt, '%Y-%m-%d')", 'date')
            .addSelect('SUM(order.totalAmount)', 'gmv')
            .addSelect('SUM(order.platformFee)', 'revenue')
            .addSelect('COUNT(order.id)', 'orderCount')
            .where('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
            .andWhere('order.createdAt >= :startDate', { startDate })
            .groupBy('date')
            .orderBy('date', 'ASC')
            .getRawMany();

        // 4. User Statistics
        const totalSellers = await this.userRepo.count({ where: { role: 'seller' as any } });
        const totalBuyers = await this.userRepo.count({ where: { role: 'buyer' as any } });

        // 5. Product Inventory
        const totalProducts = await this.productRepo.count();

        // 6. Payout Activity
        const pendingWithdrawals = await this.withdrawalRepo.count({ where: { status: 'pending' as any } });

        return {
            days,
            gmv: parseFloat(orderStats?.gmv || 0),
            revenue: parseFloat(orderStats?.revenue || 0),
            totalOrders: parseInt(orderStats?.count || 0),
            growth: {
                gmv: calcPercentChange(parseFloat(currentPeriod?.gmv || 0), parseFloat(previousPeriod?.gmv || 0)),
                revenue: calcPercentChange(parseFloat(currentPeriod?.revenue || 0), parseFloat(previousPeriod?.revenue || 0)),
                orders: calcPercentChange(parseInt(currentPeriod?.count || 0), parseInt(previousPeriod?.count || 0)),
            },
            salesOverTime: salesOverTime.map((s) => ({
                name: s.date,
                sales: parseFloat(s.gmv || 0),
                revenue: parseFloat(s.revenue || 0),
                orders: parseInt(s.orderCount || 0),
            })),
            users: {
                sellers: totalSellers,
                buyers: totalBuyers,
                total: totalSellers + totalBuyers
            },
            inventory: totalProducts,
            alerts: {
                pendingWithdrawals
            }
        };
    }

    async getSellerStats(userId: string, days = 30) {
        const user = await this.userRepo.findOne({
            where: { id: userId },
            relations: ['sellerProfile']
        });
        const sellerProfileId = user?.sellerProfile?.id;

        if (!sellerProfileId) return null;

        const now = new Date();
        const startDate = new Date(now);
        startDate.setDate(startDate.getDate() - days);

        const prevStartDate = new Date(startDate);
        prevStartDate.setDate(prevStartDate.getDate() - days);

        const paidStatuses = ['escrow_held', 'released'];

        const [stats, currentPeriod, previousPeriod, salesOverTime, totalProducts, topProducts, storeViews] =
            await Promise.all([
                this.orderRepo
                    .createQueryBuilder('order')
                    .innerJoin('order.items', 'item')
                    .select('SUM(item.priceAtPurchase * item.quantity)', 'revenue')
                    .addSelect('COUNT(DISTINCT order.id)', 'count')
                    .where('item.seller = :sellerProfileId', { sellerProfileId })
                    .andWhere('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                    .getRawOne(),
                this.orderRepo
                    .createQueryBuilder('order')
                    .innerJoin('order.items', 'item')
                    .select('SUM(item.priceAtPurchase * item.quantity)', 'revenue')
                    .addSelect('COUNT(DISTINCT order.id)', 'count')
                    .where('item.seller = :sellerProfileId', { sellerProfileId })
                    .andWhere('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                    .andWhere('order.createdAt >= :startDate', { startDate })
                    .getRawOne(),
                this.orderRepo
                    .createQueryBuilder('order')
                    .innerJoin('order.items', 'item')
                    .select('SUM(item.priceAtPurchase * item.quantity)', 'revenue')
                    .addSelect('COUNT(DISTINCT order.id)', 'count')
                    .where('item.seller = :sellerProfileId', { sellerProfileId })
                    .andWhere('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                    .andWhere('order.createdAt >= :prevStartDate', { prevStartDate })
                    .andWhere('order.createdAt < :startDate', { startDate })
                    .getRawOne(),
                this.orderRepo
                    .createQueryBuilder('order')
                    .innerJoin('order.items', 'item')
                    .select("DATE_FORMAT(order.createdAt, '%Y-%m-%d')", 'date')
                    .addSelect('SUM(item.priceAtPurchase * item.quantity)', 'revenue')
                    .addSelect('COUNT(DISTINCT order.id)', 'orderCount')
                    .where('item.seller = :sellerProfileId', { sellerProfileId })
                    .andWhere('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                    .andWhere('order.createdAt >= :startDate', { startDate })
                    .groupBy('date')
                    .orderBy('date', 'ASC')
                    .getRawMany(),
                this.productRepo.count({ where: { sellerProfileId } }),
                this.orderItemRepo
                    .createQueryBuilder('item')
                    .innerJoin('item.order', 'order')
                    .select('item.productSnapshotTitle', 'title')
                    .addSelect('SUM(item.quantity)', 'totalSold')
                    .addSelect('SUM(item.priceAtPurchase * item.quantity)', 'revenue')
                    .where('item.sellerId = :sellerProfileId', { sellerProfileId })
                    .andWhere('order.paymentStatus IN (:...statuses)', { statuses: paidStatuses })
                    .groupBy('item.productSnapshotTitle')
                    .orderBy('revenue', 'DESC')
                    .limit(5)
                    .getRawMany(),
                this.activityRepo.count({
                    where: {
                        product: { seller: { id: sellerProfileId } },
                        activityType: ActivityType.VIEW,
                    },
                }),
            ]);

        return {
            days,
            revenue: parseFloat(stats?.revenue || 0),
            totalOrders: parseInt(stats?.count || 0),
            inventory: totalProducts,
            storeViews,
            growth: {
                revenue: calcPercentChange(parseFloat(currentPeriod?.revenue || 0), parseFloat(previousPeriod?.revenue || 0)),
                orders: calcPercentChange(parseInt(currentPeriod?.count || 0), parseInt(previousPeriod?.count || 0)),
            },
            topProducts: topProducts.map((p) => ({
                title: p.title,
                totalSold: parseInt(p.totalSold || 0),
                revenue: parseFloat(p.revenue || 0),
            })),
            salesOverTime: salesOverTime.map((s) => ({
                name: s.date,
                sales: parseFloat(s.revenue || 0),
                orders: parseInt(s.orderCount || 0)
            }))
        };
    }
}
