// QuickBooks Online sync for receipts. DORMANT: nothing here is deployed or called yet.
// See QUICKBOOKS.md for how to turn it on. Every receipt already carries a sync status
// (wfReceiptCosts/{id}.qb = { status: "off" }) so receipts sent before the switch-on can be
// synced afterwards.
//
// Plan (check each call against Intuit's current API docs when this is switched on; none of it
// has been tried against QuickBooks yet):
//   1. OAuth 2.0 (Intuit Developer app): authorize at https://appcenter.intuit.com/connect/oauth2
//      with scope com.intuit.quickbooks.accounting; exchange and refresh tokens at
//      https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer. Keep tokens server-only in
//      wfQbAuth/token (same pattern as wfJobberAuth/token in jobber.js) and the company id (realmId).
//   2. One approved receipt -> one QuickBooks "Purchase" (an expense):
//      POST https://quickbooks.api.intuit.com/v3/company/{realmId}/purchase
//   3. Attach the receipt picture: POST .../v3/company/{realmId}/upload (an "Attachable" linked to
//      the Purchase).
//   4. Write back wfReceiptCosts/{id}.qb = { status: "synced", id, at } or { status: "error", error }.

// Builds the Purchase body from a receipt's admin-only costs. Account and payment ids come from the
// admin's QuickBooks settings (wfQbMeta/config: expenseAccountId, paymentAccounts by method, vendors).
function purchaseFor(costs, receipt, cfg) {
  const pay = (cfg.paymentAccounts || {})[String(costs.paymentMethod || "").toLowerCase()] || cfg.defaultPaymentAccount;
  const lines = (costs.lines || []).filter((l) => l.lineTotal != null).map((l) => ({
    DetailType: "AccountBasedExpenseLineDetail",
    Amount: l.lineTotal,
    Description: `${l.name}${l.qty ? ` x ${l.qty} ${l.unit || ""}` : ""}`.trim(),
    AccountBasedExpenseLineDetail: Object.assign({ AccountRef: { value: cfg.expenseAccountId } },
      cfg.jobCustomers && cfg.jobCustomers[receipt.jobNumber] ? { CustomerRef: { value: cfg.jobCustomers[receipt.jobNumber] }, BillableStatus: "NotBillable" } : {}),
  }));
  return {
    PaymentType: /cash/i.test(costs.paymentMethod || "") ? "Cash" : "CreditCard",
    AccountRef: { value: pay },
    TxnDate: receipt.date,
    EntityRef: cfg.vendors && cfg.vendors[receipt.vendor] ? { value: cfg.vendors[receipt.vendor], type: "Vendor" } : undefined,
    PrivateNote: `${receipt.number} · ${receipt.byName}${receipt.jobNumber ? " · Job #" + receipt.jobNumber : ""}`,
    Line: lines,
    // Sales tax: let QuickBooks apply the tax code, or map costs.taxes to TxnTaxDetail once the
    // company's tax codes are known (GST/HST, QST).
  };
}

async function syncReceipt() {
  throw Object.assign(new Error("QuickBooks sync isn't turned on yet. See QUICKBOOKS.md."), { status: 501, code: "qboff" });
}

module.exports = { purchaseFor, syncReceipt, ENABLED: false };
