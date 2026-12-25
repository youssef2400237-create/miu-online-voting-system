import { config } from '../../config/env.js';
import { createMockProvider } from './mockProvider.js';
import { createTwilioProvider } from './twilioProvider.js';

/**
 * SMS provider adapter. A provider is an object with:
 *   name: string
 *   send({ to, body }): Promise<{ delivered: boolean, providerMessageId?: string }>
 * It must throw on failure. Add new providers here and select them with SMS_PROVIDER.
 */
let provider;

export function getSmsProvider() {
  if (!provider) {
    provider = config.sms.provider === 'twilio' ? createTwilioProvider(config.sms.twilio) : createMockProvider();
  }
  return provider;
}

export function setSmsProviderForTests(custom) {
  provider = custom;
}

export async function sendSms({ to, body }) {
  return getSmsProvider().send({ to, body });
}

export function otpMessage(code, minutes) {
  return `${config.sms.brand}: your verification code is ${code}. It expires in ${minutes} minutes. Never share this code with anyone.`;
}
