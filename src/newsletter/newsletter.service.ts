import { Injectable, ConflictException, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NewsletterSubscription } from './entities/newsletter-subscription.entity';
import { MailserviceService } from 'src/mailservice/mailservice.service';
import { NotificationsService } from 'src/notifications/notifications.service';
import { NotificationType } from 'src/notifications/entities/notification.entity';
import { ContactInquiryDto } from './dto/contact-inquiry.dto';

@Injectable()
export class NewsletterService {
  private readonly logger = new Logger(NewsletterService.name);

  constructor(
    @InjectRepository(NewsletterSubscription)
    private readonly newsletterRepository: Repository<NewsletterSubscription>,
    @Optional() private readonly mailService?: MailserviceService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  async subscribe(email: string) {
    const existing = await this.newsletterRepository.findOne({ where: { email } });
    if (existing) {
      if (existing.isActive) {
        throw new ConflictException('This email is already subscribed to our newsletter.');
      }
      existing.isActive = true;
      return this.newsletterRepository.save(existing);
    }

    const subscription = this.newsletterRepository.create({ email });
    return this.newsletterRepository.save(subscription);
  }

  async unsubscribe(email: string) {
    const subscription = await this.newsletterRepository.findOne({ where: { email } });
    if (subscription) {
      subscription.isActive = false;
      await this.newsletterRepository.save(subscription);
    }
    return { message: 'Successfully unsubscribed from newsletter' };
  }

  async findAll() {
    return this.newsletterRepository.find({ order: { createdAt: 'DESC' } });
  }

  async submitContactInquiry(dto: ContactInquiryDto) {
    try {
      await this.mailService?.sendContactInquiry(dto);
    } catch (err: any) {
      this.logger.warn(`Contact inquiry email failed: ${err?.message}`);
    }

    this.notificationsService
      ?.notifyAdmins(
        `New Contact Inquiry: ${dto.subject || 'General Support'}`,
        `From ${dto.name} (${dto.email}): ${dto.message.slice(0, 200)}`,
        NotificationType.SYSTEM,
        '/dashboard/admin/notifications',
      )
      .catch(() => {});

    return {
      success: true,
      message: 'Your inquiry has been received by our support team.',
    };
  }
}
