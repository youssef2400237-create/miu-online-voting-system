import { config } from '../../config/env.js';
import { maskPhone } from '../../utils/phone.js';

/**
 * DEVELOPMENT-ONLY mock SMS adapter.
 *
 * It does NOT send anything. The message is printed to the SERVER terminal so a developer
 * can complete the flow locally without an SMS account. It is refused when
 * NODE_ENV=production (see config/env.js), the code is never returned by any API
 * response and the frontend never sees it.
 */
export function createMockProvider() {
  if (config.isProd) throw new Error('The mock SMS provider cannot be used in production.');
  const outbox = [];
  return {
    name: 'mock',
    outbox, // inspected by automated tests only; there is no HTTP route that exposes it
    async send({ to, body }) {
      outbox.push({ to, body, at: new Date() });
      if (outbox.length > 200) outbox.shift();
      if (!config.isTest) {
        console.log(`\n[MOCK SMS - NOT DELIVERED - development only] to ${maskPhone(to)}\n  ${body}\n`);
      }
      return { delivered: false, providerMessageId: null };
    }
  };
}
