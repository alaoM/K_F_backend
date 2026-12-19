import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import * as handlebars from 'handlebars';
import { EmailJobPayload } from './email.processor';

@Injectable()
export class MailserviceService {
  private readonly logger = new Logger(MailserviceService.name);

  private readonly apiUrl: string;
  private readonly apiKey: string;
  private readonly fromAddress: string;
  private readonly fromName = 'FaanKs Support';

  constructor(
    private readonly config: ConfigService,
    @Optional() @InjectQueue('email-queue') private readonly emailQueue?: Queue<EmailJobPayload>,
  ) {
    this.apiUrl = this.config.get<string>('ZEPTOMAIL_API_URL') ?? 'https://api.zeptomail.com/v1.1/email';
    // .trim() guards against dotenv including surrounding whitespace or newlines
    this.apiKey = (this.config.get<string>('ZEPTOMAIL_API_KEY') ?? '').trim();
    this.fromAddress = (this.config.get<string>('MAIL_FROM') ?? 'donotreply@faanks.com').trim();
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Compiles a Handlebars template file and returns rendered HTML.
   */
  private renderTemplate(templateName: string, context: Record<string, unknown>): string {
    const templatePath = path.join(__dirname, 'templates', `${templateName}.hbs`);
    const source = fs.readFileSync(templatePath, 'utf8');
    const compiled = handlebars.compile(source);
    return compiled(context);
  }

  /**
   * Main send entry point:
   * 1. Queues the email job into BullMQ (Redis) for high-throughput, rate-limited, auto-retrying background delivery.
   * 2. If Redis/Queue is unavailable or offline, gracefully falls back to direct HTTP delivery.
   */
  private async send(params: {
    to: string;
    toName?: string;
    subject: string;
    html: string;
  }): Promise<void> {
    if (this.emailQueue) {
      try {
        await this.emailQueue.add('send-email', params, {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000, // 5s, 10s, 20s
          },
        });
        this.logger.log(`Enqueued email job for ${params.to} — "${params.subject}"`);
        return;
      } catch (queueErr: any) {
        this.logger.warn(
          `Redis email queue unavailable (${queueErr.message}). Falling back to direct HTTP delivery.`,
        );
      }
    }

    await this.sendDirect(params);
  }

  /**
   * Direct HTTP delivery via ZeptoMail REST API (fallback / standalone).
   */
  async sendDirect(params: {
    to: string;
    toName?: string;
    subject: string;
    html: string;
  }): Promise<void> {
    const payload = {
      from: {
        address: this.fromAddress,
        name: this.fromName,
      },
      to: [
        {
          email_address: {
            address: params.to,
            name: params.toName ?? params.to,
          },
        },
      ],
      subject: params.subject,
      htmlbody: params.html,
    };

    try {
      await axios.post(this.apiUrl, payload, {
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          // ZeptoMail expects the full string: "Zoho-enczapikey <token>"
          Authorization: this.apiKey,
        },
        timeout: 15000,
      });
      this.logger.log(`Direct email sent to ${params.to} — "${params.subject}"`);
    } catch (error: any) {
      const status = error?.response?.status;
      const body = error?.response?.data;
      this.logger.error(
        `Failed to send email to ${params.to} | ` +
        `Status: ${status ?? 'N/A'} | ` +
        `Body: ${JSON.stringify(body) ?? error.message}`,
      );
      throw error;
    }
  }


  // ─── Public methods ─────────────────────────────────────────────────────────

  async sendGenericNotification(
    email: string,
    name: string,
    title: string,
    message: string,
    link?: string,
  ): Promise<void> {
    const html = this.renderTemplate('notification', {
      name,
      title,
      message,
      link,
      year: new Date().getFullYear(),
    });
    await this.send({ to: email, toName: name, subject: title, html });
  }

  async sendUserWelcome(
    user: { email: string; fullName?: string },
    verificationUrl: string,
  ): Promise<void> {
    const html = this.renderTemplate('welcome', {
      name: user.fullName ?? '',
      verificationUrl,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: user.email,
      toName: user.fullName,
      subject: 'Welcome to FaanKs – Verify Your Email',
      html,
    });
  }

  async sendPasswordReset(user: { email: string; fullName?: string }, url: string): Promise<void> {
    const html = this.renderTemplate('reset-password', {
      name: user.fullName,
      url,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: user.email,
      toName: user.fullName,
      subject: 'Password Reset Request – FaanKs',
      html,
    });
  }

  async send2FACode(user: { email: string; fullName?: string }, code: string): Promise<void> {
    const html = this.renderTemplate('otp', {
      name: user.fullName,
      otp: code,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: user.email,
      toName: user.fullName,
      subject: 'Your FaanKs Verification Code',
      html,
    });
  }

  async sendShippingNotification(
    order: { buyer?: { email?: string; fullName?: string } },
    title: string,
  ): Promise<void> {
    const html = this.renderTemplate('order-shipped', {
      name: order.buyer?.fullName ?? 'Customer',
      title,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: order.buyer?.email ?? '',
      toName: order.buyer?.fullName,
      subject: `Your order – ${title} has been shipped`,
      html,
    });
  }

  async sendDeliveryNotification(
    order: { buyer?: { email?: string; fullName?: string } },
    title: string,
  ): Promise<void> {
    const html = this.renderTemplate('order-delivered', {
      name: order.buyer?.fullName ?? 'Customer',
      title,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: order.buyer?.email ?? '',
      toName: order.buyer?.fullName,
      subject: `Your order – ${title} has been delivered`,
      html,
    });
  }

  async sendSellerProfileSetupEmail(email: string, name: string, businessName: string): Promise<void> {
    const dashboardUrl = `${(this.config.get('FRONTEND_URL') ?? 'https://faanks.com').replace(/\/$/, '')}/dashboard/seller`;
    const html = this.renderTemplate('seller-profile-setup', {
      name,
      businessName,
      dashboardUrl,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: email,
      toName: name,
      subject: `Seller Application Received: ${businessName} — FaanKs`,
      html,
    });
  }

  async sendSellerApprovalEmail(email: string, name: string): Promise<void> {
    const loginUrl = `${(this.config.get('FRONTEND_URL') ?? 'https://faanks.com').replace(/\/$/, '')}/login`;
    const html = this.renderTemplate('seller-approval', {
      name,
      loginUrl,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: email,
      toName: name,
      subject: 'Congratulations! Your FaanKs Seller Account is Approved',
      html,
    });
  }

  async sendRejectionEmail(email: string, name: string, reason: string): Promise<void> {
    const onboardingUrl = `${(this.config.get('FRONTEND_URL') ?? 'https://faanks.com').replace(/\/$/, '')}/onboarding/become-a-seller`;
    const html = this.renderTemplate('seller-rejection', {
      name,
      reason,
      onboardingUrl,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: email,
      toName: name,
      subject: 'Action Required: Update needed for your FaanKs Seller Application',
      html,
    });
  }

  async sendPaymentSuccessEmail(
    email: string,
    order: { id: string; totalAmount: number; buyer?: { fullName?: string } },
  ): Promise<void> {
    if (!email) return;
    const html = this.renderTemplate('payment-success', {
      name: order.buyer?.fullName ?? 'Customer',
      orderShortId: order.id.slice(0, 8).toUpperCase(),
      amount: Number(order.totalAmount || 0).toLocaleString(),
      year: new Date().getFullYear(),
    });
    await this.send({
      to: email,
      toName: order.buyer?.fullName,
      subject: `Payment Confirmed — Order #${order.id.slice(0, 8).toUpperCase()}`,
      html,
    });
  }

  async sendContactInquiry(payload: {
    name: string;
    email: string;
    subject?: string;
    message: string;
  }): Promise<void> {
    const supportEmail =
      (this.config.get<string>('SUPPORT_EMAIL') ?? this.fromAddress).trim();
    const safeSubject = payload.subject?.trim() || 'Customer Support Inquiry';
    const html = this.renderTemplate('notification', {
      name: 'Support Team',
      title: `Contact Form: ${safeSubject}`,
      message: `From: ${payload.name} (${payload.email})\n\n${payload.message}`,
      year: new Date().getFullYear(),
    });
    await this.send({
      to: supportEmail,
      toName: 'FaanKs Support',
      subject: `[Contact] ${safeSubject} — ${payload.name}`,
      html,
    });
  }
}

