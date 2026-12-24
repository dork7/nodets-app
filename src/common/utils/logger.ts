import { pino } from 'pino';

import { sendSlackNotification } from './slack';

// Lives outside server.ts so modules that server.ts itself loads can log without a circular import.
const loggerOriginal = pino({ name: 'server start' });

export const logger = new Proxy(loggerOriginal, {
  get: (target, prop, receiver) => {
    const originalValue = Reflect.get(target, prop, receiver);

    // Only wrap functions (logging methods)
    if (typeof originalValue === 'function') {
      return function (...args: any[]) {
        // --- Wrapper Logic for Logging Methods ---

        if (prop === 'error' || prop === 'fatal') {
          console.warn(`[Proxy-Alert] A critical ${prop} event is being logged.`);
          sendSlackNotification(`${args[1]} || ${args[0].stack}`, 'ERROR');
        }

        // Call the original function on the target object
        return originalValue.apply(target, args);
      };
    }

    // Return all other properties (e.g., logger.level, logger.child, etc.) as they are
    return originalValue;
  },
});
