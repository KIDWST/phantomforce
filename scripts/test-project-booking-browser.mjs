/* December 8 boundary: public intake stays on ChicagoShots; PhantomForce reviews it.
 * Source/backend form compatibility is covered by test:project-booking.
 * The browser contract now exercises the internal desk rather than the retired builder. */
await import('./test-project-request-desk-browser.mjs');
await import('./test-internal-request-boundary-browser.mjs');
