export function subscriptionFromRow(row) {
  return {
    subscriptionId: row.id,
    tenantId: row.tenant_id,
    channel: row.channel,
    destination: row.destination,
    filters: row.filters,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function notificationFromRow(row) {
  return {
    notificationId: row.id,
    tenantId: row.tenant_id,
    eventId: row.event_id,
    subscriptionId: row.subscription_id,
    channel: row.channel,
    destination: row.destination,
    payloadSummary: row.payload_summary,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export function eventFromRow(row) {
  return {
    eventId: row.id,
    tenantId: row.tenant_id,
    dealId: row.deal_id,
    dealStage: row.deal_stage,
    amount: row.amount != null ? Number(row.amount) : null,
    occurredAt: row.occurred_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}
