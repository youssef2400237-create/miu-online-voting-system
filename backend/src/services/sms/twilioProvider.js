import { AppError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

/**
 * Twilio SMS adapter using the REST API directly (no SDK dependency).
 * Required env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and either
 * TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID.
 */
export function createTwilioProvider({ accountSid, authToken, fromNumber, messagingServiceSid }) {
  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;

  return {
    name: 'twilio',
    async send({ to, body }) {
      const form = new URLSearchParams({ To: to, Body: body });
      if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
      else form.set('From', fromNumber);

      let response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form,
          signal: AbortSignal.timeout(10_000)
        });
      } catch (err) {
        logger.error('Twilio request failed', { error: err });
        throw new AppError(502, 'sms_delivery_failed', 'Could not send the verification SMS. Please try again shortly.');
      }

      if (!response.ok) {
        let providerCode;
        try {
          providerCode = (await response.json())?.code;
        } catch {
          providerCode = undefined;
        }
        logger.error('Twilio rejected the SMS', { status: response.status, providerCode });
        throw new AppError(502, 'sms_delivery_failed', 'Could not send the verification SMS. Please try again shortly.');
      }
      const json = await response.json();
      return { delivered: true, providerMessageId: json.sid };
    }
  };
}
