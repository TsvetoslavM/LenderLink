export function subscriptionMatchesEvent(subscription, event) {
  const f = subscription.filters || {};
  if (f.dealStage != null && String(f.dealStage).length > 0) {
    if (String(f.dealStage) !== String(event.dealStage)) return false;
  }
  if (f.minAmount != null && typeof f.minAmount === 'number') {
    if (Number(event.amount) < f.minAmount) return false;
  }
  return true;
}
