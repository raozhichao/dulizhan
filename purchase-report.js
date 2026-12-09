export async function sendPurchaseReports(purchase, env = process.env, fetchImpl = fetch) {
  if (!purchase?.livemode || !env.META_PIXEL_ID || !env.META_CAPI_TOKEN) return;
  const url = 'https://graph.facebook.com/v21.0/'+encodeURIComponent(env.META_PIXEL_ID)+
    '/events?access_token='+encodeURIComponent(env.META_CAPI_TOKEN);
  await fetchImpl(url, {
    method:'POST',
    headers:{'content-type':'application/json'},
    body: JSON.stringify({ data: [{
      event_name:'Purchase',
      event_time: Math.floor(Date.now()/1000),
      event_id: purchase.transactionId,
      action_source:'website',
      custom_data:{ currency: purchase.currency, value: purchase.value }
    }] }),
    signal: AbortSignal.timeout(8000)
  });
}
