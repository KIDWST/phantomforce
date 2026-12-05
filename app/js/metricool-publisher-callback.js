(() => {
  const params = new URLSearchParams(location.search);
  history.replaceState(null, '', location.pathname);
  const state = params.get('state'), code = params.get('code'), error = params.get('error');
  const status = document.querySelector('[data-callback-status]');
  if (!window.opener || params.getAll('state').length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(state || '') || (!error && (params.getAll('code').length !== 1 || !code || code.length > 8192 || !/^[\x21-\x7e]+$/.test(code)))) {
    status.textContent = 'This connection could not be matched. Return to PhantomForce and start publishing consent there.'; return;
  }
  try { window.opener.postMessage({ type: 'phantomforce:metricool-publisher:callback', state, ...(error ? { error: 'authorization_declined' } : { code }) }, location.origin); }
  catch { status.textContent = 'Return to PhantomForce and check publishing consent there.'; return; }
  status.textContent = error ? 'Consent was not completed. Return to PhantomForce.' : 'Consent returned. Finish in your PhantomForce window.';
})();
