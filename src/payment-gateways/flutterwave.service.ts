import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import {
  IPaymentGateway,
  InitializedPayment,
  PayoutRecipient,
  VerifiedPayment,
} from './interfaces/payment-gateway.interface';
import { SystemSettingsService } from 'src/system-settings/system-settings.service';

@Injectable()
export class FlutterwaveService implements IPaymentGateway {
  private readonly logger = new Logger(FlutterwaveService.name);

  private readonly secretKey =
    process.env.FLUTTERWAVE_SECRET_KEY || process.env.FLW_SECRET_KEY;
  private readonly flwUrl = 'https://api.flutterwave.com/v3';

  constructor(private readonly settingsService: SystemSettingsService) {}

  private get headers() {
    return {
      Authorization: `Bearer ${this.secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  validateWebhookSignature(payload: any, signature: string): boolean {
    // Flutterwave uses a secret hash header (verif-hash) instead of HMAC
    const expectedSecret =
      process.env.FLUTTERWAVE_WEBHOOK_SECRET ||
      process.env.FLUTTERWAVE_SECRET_HASH ||
      this.secretKey;

    if (!expectedSecret) {
      this.logger.warn(
        'FLUTTERWAVE_WEBHOOK_SECRET is not configured. Webhook rejected for security.',
      );
      return false;
    }

    return signature === expectedSecret;
  }

  parseWebhookEvent(body: any) {
    if (
      body?.event === 'charge.completed' &&
      body?.data?.status === 'successful'
    ) {
      let orderId = body.data.meta?.orderId;
      if (!orderId && body.data.tx_ref && body.data.tx_ref.startsWith('order-')) {
        orderId = body.data.tx_ref.replace(/^order-/, '').replace(/-\d+$/, '');
      }

      return {
        event: 'payment.success' as const,
        orderId,
        reference: body.data.tx_ref,
      };
    }

    if (body?.event === 'transfer.completed') {
      return { event: 'transfer.success' as const };
    }

    return { event: 'unknown' as const };
  }

  async initializeTransaction(
    email: string,
    amount: number,
    metadata: Record<string, any>,
  ): Promise<InitializedPayment> {
    try {
      const tx_ref = `order-${metadata?.orderId}-${Date.now()}`;
      const frontendUrl = (process.env.FRONTEND_URL || 'https://faanks.com').replace(/\/$/, '');

      const response = await axios.post(
        `${this.flwUrl}/payments`,
        {
          tx_ref,
          amount,
          currency: 'NGN',
          redirect_url: `${frontendUrl}/checkout?gateway=flutterwave`,
          customer: {
            email,
          },
          meta: metadata,
          customizations: {
            title: process.env.APP_NAME || 'FaanKs',
            description: `Payment for Order #${metadata?.orderId?.slice?.(0, 8) || ''}`,
          },
        },
        { headers: this.headers },
      );

      this.logger.log(`Flutterwave payment initialized: tx_ref ${tx_ref}`);

      return {
        authorization_url: response.data?.data?.link,
        reference: tx_ref,
      };
    } catch (error) {
      this.handleError(error, 'Initializing Flutterwave Transaction');
    }
  }

  async verifyTransaction(reference: string): Promise<VerifiedPayment> {
    try {
      const cleanRef = reference?.trim();
      if (!cleanRef) {
        return {
          status: 'failed',
          reference: '',
          orderId: '',
          amount: 0,
        };
      }

      let response;
      // If numeric ID, verify by transaction ID; otherwise verify by merchant reference (tx_ref)
      if (/^\d+$/.test(cleanRef)) {
        response = await axios.get(
          `${this.flwUrl}/transactions/${cleanRef}/verify`,
          { headers: this.headers },
        );
      } else {
        response = await axios.get(
          `${this.flwUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(cleanRef)}`,
          { headers: this.headers },
        );
      }

      const d = response.data?.data;
      if (!d) {
        return {
          status: 'failed',
          reference: cleanRef,
          orderId: '',
          amount: 0,
        };
      }

      let orderId = d.meta?.orderId;
      if (!orderId && d.tx_ref && d.tx_ref.startsWith('order-')) {
        orderId = d.tx_ref.replace(/^order-/, '').replace(/-\d+$/, '');
      }

      this.logger.log(
        `Flutterwave Transaction Verified: Ref ${d.tx_ref} - Status: ${d.status}`,
      );

      return {
        status: d.status === 'successful' ? 'success' : 'failed',
        reference: d.tx_ref || cleanRef,
        orderId: orderId || '',
        amount: d.amount,
      };
    } catch (error: any) {
      this.logger.error(
        `[Flutterwave Verify Error] Ref: ${reference} - ${error?.response?.data?.message || error?.message}`,
      );
      return {
        status: 'failed',
        reference,
        orderId: '',
        amount: 0,
      };
    }
  }

  async createRecipient(
    name: string,
    accountNumber: string,
    bankCode: string,
  ): Promise<PayoutRecipient> {
    try {
      const res = await axios.post(
        `${this.flwUrl}/beneficiaries`,
        {
          account_number: accountNumber,
          account_bank: bankCode,
          beneficiary_name: name,
        },
        { headers: this.headers },
      );

      this.logger.log(
        `Flutterwave Beneficiary Created: ${name} (${accountNumber})`,
      );

      return { recipientCode: String(res.data?.data?.id) };
    } catch (error) {
      this.handleError(error, 'Creating Flutterwave Beneficiary');
    }
  }

  async createTransfer(
    amount: number,
    recipientCode: string,
    narration: string,
  ) {
    try {
      const response = await axios.post(
        `${this.flwUrl}/transfers`,
        {
          beneficiary: recipientCode,
          amount,
          narration,
          currency: 'NGN',
          reference: `TRF-FLW-${Date.now()}`,
        },
        { headers: this.headers },
      );

      this.logger.warn(
        `FLUTTERWAVE PAYOUT TRIGGERED: Amount ${amount} to Beneficiary ${recipientCode}`,
      );

      return {
        success: true,
        transfer_code: String(response.data?.data?.id),
        data: response.data?.data,
      };
    } catch (error: any) {
      this.handleError(error, 'Creating Flutterwave Transfer');
    }
  }

  async getBanks() {
    try {
      const res = await axios.get(`${this.flwUrl}/banks/NG?include_provider_type=1`, {
        headers: this.headers,
      });
      return res.data?.data;
    } catch (error) {
      this.handleError(error, 'Fetching Flutterwave Banks');
    }
  }

  async resolveAccount(accountNumber: string, bankCode: string) {
    try {
      const res = await axios.post(
        `${this.flwUrl}/accounts/resolve`,
        { account_number: accountNumber, account_bank: bankCode },
        { headers: this.headers },
      );
      this.logger.log(
        `Flutterwave Account Resolved: ${accountNumber} at ${bankCode}`,
      );
      return res.data?.data;
    } catch (error) {
      this.handleError(error, 'Resolving Flutterwave Account');
    }
  }

  async calculateTransactionFee(amount: number): Promise<number> {
    const [percent, cap] = await Promise.all([
      this.settingsService.getNumber('GATEWAY_FLUTTERWAVE_PERCENT', 0.014),
      this.settingsService.getNumber('GATEWAY_FLUTTERWAVE_CAP', 2000),
    ]);

    const flatFee = await this.settingsService.getNumber(
      'GATEWAY_FLUTTERWAVE_FLAT_FEE',
      0,
    );
    const minForFlat = await this.settingsService.getNumber(
      'GATEWAY_FLUTTERWAVE_MIN_FOR_FLAT',
      0,
    );

    const fee =
      amount * percent +
      (flatFee > 0 && minForFlat > 0 && amount >= minForFlat ? flatFee : 0);

    return Math.min(fee, cap);
  }

  async refundTransaction(reference: string, amount?: number) {
    try {
      // Flutterwave requires the numeric transaction ID to initiate a refund
      let txId = /^\d+$/.test(reference) ? reference : '';
      if (!txId) {
        const lookup = await axios.get(
          `${this.flwUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
          { headers: this.headers },
        );
        txId = String(lookup.data?.data?.id || '');
      }
      if (!txId) {
        return {
          success: false,
          reference,
          message: 'Could not locate Flutterwave transaction ID for refund',
        };
      }

      const payload: Record<string, any> = {};
      if (amount !== undefined && amount > 0) {
        payload.amount = amount;
      }

      const res = await axios.post(
        `${this.flwUrl}/transactions/${txId}/refund`,
        payload,
        { headers: this.headers },
      );

      this.logger.log(`Flutterwave Refund Initiated for Tx ${txId} (${reference})`);
      return {
        success: true,
        reference: String(res.data?.data?.id ?? txId),
        message: res.data?.message || 'Refund initiated',
      };
    } catch (error: any) {
      this.logger.error(
        `[Flutterwave Refund Error] Ref: ${reference} - ${error?.response?.data?.message || error?.message}`,
      );
      return {
        success: false,
        reference,
        message: error?.response?.data?.message || error?.message || 'Refund failed',
      };
    }
  }

  private handleError(error: any, context: string) {
    const axiosError = error as AxiosError<any>;

    this.logger.error(
      `[${context}] Error: ${axiosError.response?.data?.message || axiosError.message}`,
      axiosError.response?.data || 'No Response Data',
    );

    if (axiosError.response) {
      const status = axiosError.response.status;
      const message =
        axiosError.response.data?.message || 'Payment provider error';

      if (status === 401) {
        throw new InternalServerErrorException(
          'Flutterwave payment gateway configuration error',
        );
      }
      if (status === 422) {
        throw new BadRequestException(message);
      }

      throw new BadRequestException(message);
    }

    if (axiosError.request) {
      throw new ServiceUnavailableException(
        'Payment service is temporarily unreachable. Please try again later.',
      );
    }

    throw new InternalServerErrorException(
      'An unexpected error occurred during payment processing',
    );
  }
}